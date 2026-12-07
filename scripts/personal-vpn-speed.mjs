// Read-only, fixed-target diagnostics. No installation, service reload or sysctl writes.
export const speedTestScript = String.raw`python3 - <<'PY'
import datetime, json, os, re, shutil, subprocess, sys, time
from pathlib import Path

def command(args, timeout=10):
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        return {'exit': p.returncode, 'stdout': p.stdout.strip(), 'stderr': p.stderr.strip()[:300]}
    except (OSError, subprocess.TimeoutExpired) as e:
        return {'exit': None, 'error': type(e).__name__}

def counters():
    result = {}
    for file, section, keys in [
        ('/proc/net/snmp', 'Tcp:', ['OutSegs', 'RetransSegs', 'InErrs']),
        ('/proc/net/netstat', 'TcpExt:', ['TCPSynRetrans', 'TCPTimeouts', 'TCPFastRetrans']),
    ]:
        lines = Path(file).read_text().splitlines()
        for i, line in enumerate(lines[:-1]):
            if line.startswith(section) and not lines[i+1].split()[1].isdigit():
                continue
            if line.startswith(section):
                data = dict(zip(line.split()[1:], map(int, lines[i+1].split()[1:])))
                result.update({key: data.get(key, 0) for key in keys})
                break
    return result

def cpu_sample():
    def ticks():
        return list(map(int, Path('/proc/stat').read_text().splitlines()[0].split()[1:9]))
    before = ticks()
    time.sleep(1)
    delta = [b-a for a,b in zip(before, ticks())]
    total = max(sum(delta), 1)
    return {'busy_percent': round(100*(total-delta[3]-delta[4])/total, 2),
            'iowait_percent': round(100*delta[4]/total, 2),
            'steal_percent': round(100*delta[7]/total, 2)}

def proxy_connections():
    raw = command(['ss', '-tin', 'state', 'established', '( sport = :8443 )'])
    text = raw.get('stdout', '')
    rtts = [float(v) for v in re.findall(r'\brtt:([\d.]+)/', text)]
    retrans = [int(v) for v in re.findall(r'\bretrans:\d+/(\d+)', text)]
    return {'connections_with_rtt': len(rtts), 'rtt_ms': rtts,
            'reported_total_retransmissions': sum(retrans)}

curl = ['curl', '--ipv4', '--noproxy', '*', '--silent', '--show-error',
        '--connect-timeout', '5', '--max-time', '15', '--proto', '=https']
def transfer(label, url, expected_bytes, extra=None, body=None):
    print('Testing server network: ' + label, file=sys.stderr, flush=True)
    args = curl + ['--max-filesize', str(expected_bytes), '--output', '/dev/null',
                   '--write-out', '%{json}'] + (extra or []) + [url]
    try:
        p = subprocess.run(args, input=body, capture_output=True, timeout=18)
        m = json.loads(p.stdout)
        result = {'name': label, 'exit': p.returncode, 'http': m['http_code'],
                  'remote_ip': m['remote_ip'], 'dns_seconds': m['time_namelookup'],
                  'connect_seconds': m['time_connect'], 'tls_seconds': m['time_appconnect'],
                  'ttfb_seconds': m['time_starttransfer'], 'total_seconds': m['time_total'],
                  'download_bytes': m['size_download'], 'upload_bytes': m['size_upload'],
                  'download_mbps': round(m['speed_download']*8/1000000, 3),
                  'upload_mbps': round(m['speed_upload']*8/1000000, 3)}
        count = m['size_upload'] if body is not None else m['size_download']
        result['complete'] = p.returncode == 0 and 200 <= m['http_code'] < 300 and count == expected_bytes
        if p.returncode:
            result['error'] = p.stderr.decode(errors='replace').strip()[:300]
        print(json.dumps(result), file=sys.stderr, flush=True)
        return result
    except (OSError, ValueError, subprocess.TimeoutExpired) as e:
        result = {'name': label, 'complete': False, 'error': type(e).__name__}
        print(json.dumps(result), file=sys.stderr, flush=True)
        return result

memory = {}
for line in Path('/proc/meminfo').read_text().splitlines():
    name, value = line.split(':', 1)
    if name in ['MemTotal', 'MemAvailable', 'SwapTotal', 'SwapFree']:
        memory[name + '_kib'] = int(value.strip().split()[0])
disk = shutil.disk_usage('/')
report = {'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
          'hostname': os.uname().nodename, 'cpu_count': os.cpu_count(),
          'load_average': list(os.getloadavg()), 'memory': memory,
          'disk_free_bytes': disk.free, 'cpu_before': cpu_sample(),
          'service': command(['systemctl', 'show', 'personal-vpn', '-p', 'ActiveState',
                     '-p', 'NRestarts', '-p', 'MemoryCurrent', '-p', 'CPUUsageNSec',
                     '-p', 'CPUQuotaPerSecUSec', '-p', 'MemoryMax']),
          'tcp_settings': command(['sysctl', 'net.ipv4.tcp_congestion_control',
                           'net.ipv4.tcp_available_congestion_control', 'net.core.default_qdisc']),
          'proxy_connections_before': proxy_connections(), 'transfers': []}
before = counters()
print(json.dumps({'server_baseline': report}), file=sys.stderr, flush=True)
trace = command(curl + ['--max-filesize', '4096', 'https://www.cloudflare.com/cdn-cgi/trace'], 18)
fields = dict(line.split('=', 1) for line in trace.get('stdout', '').splitlines() if '=' in line)
report['cloudflare_trace'] = {key: fields.get(key) for key in ['ip', 'loc', 'colo']}
for run in range(2):
    report['transfers'].append(transfer('cloudflare_download_' + str(run+1),
        'https://speed.cloudflare.com/__down?bytes=8388608', 8388608))
report['transfers'].append(transfer('vultr_singapore_download',
    'https://sgp-ping.vultr.com/vultr.com.100MB.bin', 8388608,
    ['--range', '0-8388607']))
report['transfers'].append(transfer('cloudflare_upload',
    'https://speed.cloudflare.com/__up?bytes=4194304', 4194304,
    ['--header', 'Content-Type: application/octet-stream', '--data-binary', '@-'],
    bytes(4194304)))
report['ping'] = {}
for target in ['1.1.1.1', '8.8.8.8']:
    report['ping'][target] = command(['ping', '-n', '-c', '5', '-i', '0.2', '-W', '2', '-w', '5', target], 7)
after = counters()
report['tcp_counter_delta'] = {key: after[key]-before[key] for key in before}
report['proxy_connections_after'] = proxy_connections()
report['cpu_after'] = cpu_sample()
report['network_devices'] = [line.strip() for line in Path('/proc/net/dev').read_text().splitlines()[2:]
                             if not line.split(':', 1)[0].strip() == 'lo']
report['limits'] = ['Fixed HTTPS targets; no redirects, installation, restart or configuration changes.',
                   'Download payload budget 24 MiB, upload payload budget 4 MiB, plus bounded protocol overhead.',
                   'Server transfer speeds do not measure mainland client access; TCP counters are host-wide.']
print(json.dumps(report, ensure_ascii=False))
PY
`;
