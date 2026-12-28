export function apkCacheTestScript(files) {
  const payload = Buffer.from(JSON.stringify(files)).toString('base64');
  return String.raw`python3 - <<'PY'
import base64, hashlib, hmac, http.client, http.server, json, os, re, socket, subprocess, tempfile, threading, time
from pathlib import Path

files = json.loads(base64.b64decode('${payload}'))
apk = os.urandom(2 * 1024 * 1024)
sha = hashlib.sha256(apk).hexdigest()
release_id = '11111111-1111-4111-8111-111111111111'
state = {'published': True, 'auth_error': False, 'identity': True, 'origin_error': False,
         'auth_calls': 0, 'origin_calls': 0, 'origin_ranges': []}
passed = []

def link(expiry=None):
    expiry = expiry or int(time.time()) + 1600
    token = hashlib.sha256(('fixture:' + str(expiry)).encode()).hexdigest()
    return '/app-downloads/' + release_id + '/' + str(expiry) + '/' + token

class QuietHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def reply(self, status, headers=None, body=b''):
        self.send_response(status)
        for key, value in (headers or {}).items(): self.send_header(key, value)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if self.command != 'HEAD':
            try: self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError): pass

class Auth(QuietHandler):
    def do_GET(self):
        state['auth_calls'] += 1
        original = self.headers.get('X-Original-URI', '')
        match = re.fullmatch(r'/app-downloads/' + release_id + r'/(\d{10})/([a-f0-9]{64})', original)
        if state['auth_error']: return self.reply(503)
        if not state['published'] or not match or self.headers.get('X-Gateway-Secret') != 'a' * 64:
            return self.reply(403)
        expiry = int(match.group(1))
        expected = hashlib.sha256(('fixture:' + str(expiry)).encode()).hexdigest()
        if not int(time.time()) < expiry <= int(time.time()) + 1800 or not hmac.compare_digest(match.group(2), expected):
            return self.reply(403)
        headers = {'Cache-Control': 'no-store', 'X-Asset-Upstream': 'https://private.invalid/hidden-bucket/test'}
        if state['identity']: headers['X-Asset-Resource'] = 'apk:v1:' + release_id + ':' + sha
        return self.reply(204, headers)

class Origin(QuietHandler):
    def do_GET(self):
        state['origin_calls'] += 1
        state['origin_ranges'].append(self.headers.get('Range'))
        assert self.headers.get('Cookie') is None
        assert self.headers.get('Authorization') is None
        assert self.headers.get('If-None-Match') is None
        if state['origin_error']: return self.reply(503)
        self.reply(200, {'Content-Type': 'application/vnd.android.package-archive',
                        'Cache-Control': 'private, no-store', 'Set-Cookie': 'secret=fixture',
                        'X-Asset-Upstream': 'https://private.invalid/hidden-bucket/test',
                        'X-Asset-Resource': 'private-fixture', 'X-Accel-Buffering': 'no'}, apk)

servers = [http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) for handler in [Auth, Origin]]
for server in servers: threading.Thread(target=server.serve_forever, daemon=True).start()
process = None
try:
    with tempfile.TemporaryDirectory(prefix='hulaquan-apk-cache-test-') as folder:
        directory = Path(folder)
        directory.chmod(0o755)
        cache = directory/'cache'; cache.mkdir(mode=0o700)
        import pwd
        account = pwd.getpwnam('www-data'); os.chown(cache, account.pw_uid, account.pw_gid)
        for name, text in files.items():
            text = text.replace('/etc/nginx/hulaquan/', str(directory) + '/')
            text = text.replace('/var/cache/nginx/hulaquan-apk', str(cache))
            text = text.replace('proxy_pass https://edge_api/internal/assets/authorize;', 'proxy_pass http://fixture_auth/internal/assets/authorize;')
            text = text.replace('proxy_pass https://edge_media;', 'proxy_pass http://fixture_origin;')
            (directory/name).write_text(text)
        (directory/'secret.conf').write_text('proxy_set_header X-Gateway-Secret "' + 'a'*64 + '";\n')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
        config = '''user www-data;
worker_processes 1;
pid ''' + str(directory/'nginx.pid') + ''';
error_log ''' + str(directory/'error.log') + ''' crit;
events { worker_connections 128; }
http {
  access_log off;
  map $host $edge_origin_host { default $host; }
  include ''' + str(directory/'apk-cache.conf') + ''';
  upstream fixture_auth { server 127.0.0.1:''' + str(servers[0].server_port) + '''; }
  upstream fixture_origin { server 127.0.0.1:''' + str(servers[1].server_port) + '''; }
  server {
    listen 127.0.0.1:''' + str(port) + ''';
    if ($http_range ~ ',') { return 400; }
    include ''' + str(directory/'apk-locations.conf') + ''';
  }
}
'''
        config_path = directory/'test.conf'; config_path.write_text(config)
        check = subprocess.run(['nginx', '-t', '-p', folder, '-c', str(config_path)], capture_output=True, text=True)
        if check.returncode: raise RuntimeError(check.stderr)
        process = subprocess.Popen(['nginx', '-p', folder, '-c', str(config_path), '-g', 'daemon off;'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        ready = False
        for _ in range(50):
            try:
                with socket.create_connection(('127.0.0.1', port), timeout=0.1): ready = True; break
            except OSError: time.sleep(0.05)
        assert ready, 'isolated Nginx did not start'

        def request(path, method='GET', headers=None, host='media.hulaquan.tv'):
            client = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
            try:
                client.request(method, path, headers={'Host': host, **(headers or {})})
                response = client.getresponse()
                return response.status, dict((k.lower(), v) for k,v in response.getheaders()), response.read()
            finally: client.close()

        url = link()
        calls = state['auth_calls']
        status, headers, body = request(url, headers={'Range': 'bytes=1024-2047', 'Cookie': 'private=test', 'Authorization': 'Bearer fixture'})
        assert status == 206 and body == apk[1024:2048]
        assert headers.get('content-range') == 'bytes 1024-2047/' + str(len(apk))
        assert headers.get('x-edge-download-cache') == 'MISS'
        passed.append('first Range returns correct bytes and fills full immutable cache')

        status, headers, body = request(url)
        assert status == 200 and body == apk and headers.get('x-edge-download-cache') == 'HIT'
        assert state['origin_calls'] == 1 and state['origin_ranges'] == [None]
        assert state['auth_calls'] == calls + 2
        for key in ['x-asset-upstream', 'x-asset-resource', 'set-cookie', 'location']:
            assert key not in headers, key
        assert headers.get('cache-control') == 'private, no-store'
        passed.append('warm full GET reauthorizes, avoids origin, hides private headers')

        renewed = link(int(time.time()) + 1700)
        status, headers, body = request(renewed, headers={'Range': 'bytes=1048576-'})
        assert status == 206 and body == apk[1048576:] and headers.get('x-edge-download-cache') == 'HIT'
        assert state['origin_calls'] == 1
        status, headers, body = request(renewed, method='HEAD')
        assert status == 200 and body == b'' and int(headers['content-length']) == len(apk)
        assert headers.get('x-edge-download-cache') == 'HIT'
        passed.append('renewed credential shares cache; HEAD and resume remain correct')

        assert request(url, headers={'Range': 'bytes=0-1,8-9'})[0] == 400
        assert request(url, headers={'Range': 'bytes=' + str(len(apk)) + '-'})[0] == 416
        assert request(url, method='POST')[0] == 403
        assert request(url, host='api.hulaquan.tv')[0] == 404
        assert request('/_edge_apk_auth')[0] == 404
        passed.append('multi Range, invalid Range, write method, wrong Host, public auth rejected')

        forged = url[:-1] + ('0' if url[-1] != '0' else '1')
        for denied in [forged, link(int(time.time()) - 1), url + '?extra=1']:
            assert request(denied)[0] == 403
        state['published'] = False
        status, headers, body = request(url)
        assert status == 403 and body != apk
        assert request(url, method='HEAD')[0] == 403
        assert request(url, headers={'Range': 'bytes=0-1'})[0] == 403
        passed.append('forgery, expiry, query mutation and withdrawal cannot bypass warm cache')

        state['published'] = True; state['auth_error'] = True
        assert request(url)[0] == 503
        state['auth_error'] = False; state['identity'] = False
        before = state['origin_calls']
        assert request(url)[0] == 200
        assert request(url)[0] == 200
        assert state['origin_calls'] == before + 2
        passed.append('authorization outage fails closed; missing identity bypasses caching')
        print(json.dumps({'passed': passed, 'auth_calls': state['auth_calls'], 'origin_calls': state['origin_calls'],
                          'scope': 'isolated loopback Nginx and synthetic APK; no production DB changes'}))
finally:
    if process is not None:
        process.terminate()
        try: process.wait(timeout=5)
        except subprocess.TimeoutExpired: process.kill(); process.wait()
    for server in servers: server.shutdown(); server.server_close()
PY
`;
}
