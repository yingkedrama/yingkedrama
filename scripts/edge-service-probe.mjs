// Fixed, unauthenticated HTTPS probes. No downloaded scripts, accounts or API keys.
export const serviceProbeScript = String.raw`set -eu
python3 - <<'PY'
import concurrent.futures
import datetime
import html
import json
from pathlib import Path
import re
import socket
import subprocess
import tempfile
from urllib.parse import urlsplit, urlunsplit

def egress(family):
    result = subprocess.run([
        'curl', family, '--noproxy', '*', '--proto', '=https',
        '--connect-timeout', '5', '--max-time', '10', '-sS',
        'https://api64.ipify.org',
    ], capture_output=True, text=True)
    value = result.stdout.strip()
    try:
        socket.inet_pton(socket.AF_INET6 if family == '-6' else socket.AF_INET, value)
        return value if result.returncode == 0 else None
    except OSError:
        return None

def dns_check(host):
    local = {}
    reference = {}
    for record, family in [('A', socket.AF_INET), ('AAAA', socket.AF_INET6)]:
        try:
            local[record] = sorted(set(item[4][0] for item in socket.getaddrinfo(host, 443, family, socket.SOCK_STREAM)))
        except OSError:
            local[record] = []
        result = subprocess.run([
            'curl', '-4', '--noproxy', '*', '--proto', '=https',
            '--connect-timeout', '4', '--max-time', '8', '-sS',
            '--resolve', 'cloudflare-dns.com:443:1.1.1.1',
            '-H', 'Accept: application/dns-json',
            'https://cloudflare-dns.com/dns-query?name=' + host + '&type=' + record,
        ], capture_output=True, text=True)
        try:
            data = json.loads(result.stdout)
            reference[record] = [item['data'] for item in data.get('Answer', []) if item.get('type') == (1 if record == 'A' else 28)]
        except (ValueError, KeyError, TypeError):
            reference[record] = None
    return {'host': host, 'system_dns': local, 'cloudflare_doh': reference}

targets = [
    ('claude_login', 'https://claude.ai/login'),
    ('claude_api', 'https://api.anthropic.com/v1/models'),
    ('tiktok_home', 'https://www.tiktok.com/'),
    ('netflix_home', 'https://www.netflix.com/'),
    ('netflix_login', 'https://www.netflix.com/login'),
]
markers = [
    'unsupported_country', 'unsupported-country', 'unsupported region',
    'app unavailable in region',
    'not available in your region', 'not available in your country',
    'request not allowed', 'access denied', 'just a moment',
    'you seem to be using a vpn or proxy',
]

def probe(task):
    family, attempt, name, url, forced_ip = task
    with tempfile.TemporaryDirectory(prefix='edge-connectivity-') as directory:
        body_file = Path(directory) / 'body'
        headers_file = Path(directory) / 'headers'
        command = [
            'curl', family, '--noproxy', '*', '--proto', '=https',
            '--proto-redir', '=https', '--location', '--max-redirs', '4',
            '--connect-timeout', '5', '--max-time', '20',
            '--max-filesize', '2097152', '--silent', '--show-error',
            '--output', str(body_file), '--dump-header', str(headers_file),
            '--write-out', '%{json}', url,
        ]
        if forced_ip:
            address = '[' + forced_ip + ']' if family == '-6' else forced_ip
            command[-1:] = ['--resolve', urlsplit(url).hostname + ':443:' + address, url]
        result = subprocess.run(command, capture_output=True, text=True)
        try:
            timing = json.loads(result.stdout)
        except ValueError:
            timing = {}
        body = body_file.read_text(errors='replace') if body_file.exists() else ''
        headers = headers_file.read_text(errors='replace') if headers_file.exists() else ''
        title = re.search(r'<title[^>]*>(.*?)</title>', body, re.I | re.S)
        visible = re.sub(r'<(?:script|style)\b[^>]*>.*?</(?:script|style)>', ' ', body, flags=re.I | re.S)
        visible = html.unescape(re.sub(r'<[^>]+>', ' ', visible))
        final = urlsplit(timing.get('url_effective', url))
        output = {
            'service': name, 'family': family[1:], 'attempt': attempt,
            'dns_mode': 'cloudflare_reference' if forced_ip else 'system',
            'initial_forced_ip': forced_ip,
            'http_status': timing.get('http_code', 0),
            'curl_exit': result.returncode,
            'remote_ip': timing.get('remote_ip', ''),
            'final_url': urlunsplit((final.scheme, final.netloc, final.path, '', '')),
            'redirects': timing.get('num_redirects', 0),
            'response_bytes': timing.get('size_download', 0),
            'title': html.unescape(re.sub(r'\s+', ' ', title.group(1))).strip()[:160] if title else '',
            'visible_text_excerpt': re.sub(r'\s+', ' ', visible).strip()[:200],
            'restriction_markers': [marker for marker in markers if marker in body.lower()],
            'cloudflare_challenge': bool(re.search(r'^cf-mitigated:\s*challenge', headers, re.I | re.M)),
            'timing_ms': {
                label: round(timing.get(key, 0) * 1000, 1)
                for label, key in [
                    ('dns', 'time_namelookup'), ('tcp', 'time_connect'),
                    ('tls', 'time_appconnect'), ('first_byte', 'time_starttransfer'),
                    ('total', 'time_total'),
                ]
            },
        }
        if name == 'claude_api':
            try:
                error = json.loads(body).get('error', {})
                output['api_error'] = {
                    key: str(error[key])[:200]
                    for key in ['type', 'message'] if key in error
                }
            except (ValueError, AttributeError):
                pass
        if result.returncode:
            # Only curl's static error prefix, never response data or full URLs.
            output['transport_error'] = result.stderr.splitlines()[0].split(': ', 1)[-1][:160] if result.stderr else ''
        return output

ipv4 = egress('-4')
ipv6 = egress('-6')
resolvers = [line.split()[1] for line in Path('/etc/resolv.conf').read_text().splitlines() if line.strip().startswith('nameserver ')]
with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
    dns_results = list(pool.map(dns_check, ['claude.ai', 'api.anthropic.com', 'www.tiktok.com', 'www.netflix.com']))
families = ['-4'] + (['-6'] if ipv6 else [])
tasks = [(family, attempt, name, url, None) for family in families for attempt in [1, 2] for name, url in targets]
# Diagnose a possible DNS relay without changing the host's resolver or routing.
for name, url in targets:
    if not name.startswith('claude_'):
        continue
    dns = next(item for item in dns_results if item['host'] == urlsplit(url).hostname)
    for family in families:
        addresses = dns['cloudflare_doh'].get('A' if family == '-4' else 'AAAA')
        if addresses:
            tasks.append((family, 1, name, url, addresses[0]))
with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
    results = list(pool.map(probe, tasks))
print(json.dumps({
    'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    'host': socket.gethostname(), 'ipv4': ipv4, 'ipv6': ipv6,
    'proxy_environment': 'ignored by curl --noproxy *',
    'resolvers': resolvers, 'dns_checks': dns_results,
    'scope': 'Unauthenticated HTTPS only; no browser JavaScript, login, account operation or media playback.',
    'results': results,
}, ensure_ascii=False))
PY
`;
