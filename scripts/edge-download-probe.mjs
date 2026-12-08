export function downloadProbeScript(release) {
  if (
    !/^https:\/\/(?:media|download)\.hulaquan\.tv\/app-downloads\/[a-f0-9-]{36}\/\d{10}\/[a-f0-9]{64}$/.test(
      release.downloadUrl,
    ) ||
    !/^[a-f0-9]{64}$/.test(release.sha256) ||
    !Number.isSafeInteger(release.sizeBytes) ||
    release.sizeBytes < 100 ||
    release.sizeBytes > 67108864
  )
    throw new Error('Invalid published APK diagnostic target');
  const payload = Buffer.from(
    JSON.stringify({
      downloadUrl:
        'https://media.hulaquan.tv' + new URL(release.downloadUrl).pathname,
      sha256: release.sha256,
      sizeBytes: release.sizeBytes,
      versionCode: release.versionCode,
    }),
  ).toString('base64');
  return String.raw`python3 - <<'PY'
import base64, datetime, hashlib, json, os, re, shutil, subprocess, sys, tempfile
from pathlib import Path
release = json.loads(base64.b64decode('${payload}'))
secret_file = Path('/etc/nginx/hulaquan/secret.conf').read_text()
match = re.fullmatch(r'proxy_set_header X-Gateway-Secret "([a-f0-9]{64})";\n', secret_file)
if not match: raise RuntimeError('Invalid gateway identity file')
secret = match.group(1)
nginx = subprocess.run(['nginx', '-V'], capture_output=True, text=True)
report = {'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
          'versionCode': release['versionCode'], 'sizeBytes': release['sizeBytes'],
          'nginx_auth_request': '--with-http_auth_request_module' in nginx.stderr,
          'load_average': list(os.getloadavg()), 'disk_free_bytes': shutil.disk_usage('/').free,
          'samples': []}
with tempfile.TemporaryDirectory(prefix='hulaquan-apk-probe-') as directory:
    headers = Path(directory)/'headers'
    body = Path(directory)/'body'
    for route in ['vercel_origin', 'hong_kong_edge']:
        for attempt in range(2):
            config = 'url = ' + json.dumps(release['downloadUrl']) + '\n'
            args = ['curl', '--noproxy', '*', '--ipv4', '--silent', '--show-error',
                    '--connect-timeout', '5', '--max-time', '25', '--max-filesize', '1048576',
                    '--range', '0-1048575', '--dump-header', str(headers),
                    '--output', str(body), '--write-out', '%{json}', '--config', '-']
            if route == 'vercel_origin':
                args += ['--connect-to', 'media.hulaquan.tv:443:f97eb7291cb44d57.vercel-dns-017.com:443']
                config += 'header = ' + json.dumps('X-Gateway-Secret: ' + secret) + '\n'
                config += 'header = "X-Gateway-Client-IP: 38.207.177.63"\n'
            else:
                args += ['--resolve', 'media.hulaquan.tv:443:127.0.0.1']
            p = subprocess.run(args, input=config, text=True, capture_output=True, timeout=30)
            try:
                m = json.loads(p.stdout)
                item = {'route': route, 'attempt': attempt + 1, 'exit': p.returncode,
                        'http': m['http_code'], 'ttfb': m['time_starttransfer'],
                        'seconds': m['time_total'], 'bytes': m['size_download'],
                        'bytes_per_second': m['speed_download']}
            except ValueError:
                item = {'route': route, 'attempt': attempt + 1, 'exit': p.returncode}
            allowed = ['content-range', 'content-length', 'cache-control', 'x-download-cache',
                       'x-edge-download-cache', 'x-hulaquan-edge', 'x-vercel-cache']
            item['headers'] = {}
            if headers.exists():
                for line in headers.read_text().splitlines():
                    key, sep, value = line.partition(':')
                    if sep and key.lower() in allowed: item['headers'][key.lower()] = value.strip()
            report['samples'].append(item)
            print(json.dumps(item), file=sys.stderr, flush=True)
print(json.dumps(report))
PY
`;
}
