import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { deploymentBrand } from './cloud-brand.mjs';
import { isIP } from 'node:net';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(3).filter((value) => value !== '--');
const brandArgs = args[0] === '--brand' ? args.splice(0, 2) : [];
if (
  (brandArgs.length && !['probe-relay', 'build-relay'].includes(args[1])) ||
  args.length !== 2 ||
  args[0] !== '--action' ||
  ![
    'apply',
    'apply-ouba',
    'diagnose',
    'restore',
    'check',
    'probe-services',
    'probe-downloads',
    'test-download-cache',
    'probe-transport',
    'build-relay',
    'probe-relay',
    'test-relay',
  ].includes(args[1])
)
  throw new Error(
    'Usage: pnpm infra:edge --action apply|apply-ouba|diagnose|restore|check|probe-services|probe-downloads|test-download-cache|probe-transport|probe-relay|test-relay|build-relay (build-relay and probe-relay accept --brand before --action)',
  );
if (args[1] === 'test-relay') {
  execFileSync(process.execPath, ['--test', 'scripts/apk-relay.test.mjs'], {
    cwd: root,
    stdio: 'inherit',
  });
  process.exit(0);
}
if (args[1] === 'build-relay') {
  const { buildRelay } = await import('./apk-relay-build.mjs');
  await buildRelay(root, deploymentBrand(brandArgs));
  process.exit(0);
}
if (args[1] === 'probe-relay') {
  const { probeApkRelay } = await import('./apk-relay-probe.mjs');
  await probeApkRelay(root, deploymentBrand(brandArgs));
  process.exit(0);
}
const target = JSON.parse(
  await readFile(resolve(root, '.local/edge/target.json'), 'utf8'),
);
if (
  isIP(target.host) !== 4 ||
  !Number.isInteger(target.port) ||
  target.port < 1 ||
  target.port > 65535
)
  throw new Error('Invalid edge host or port');
const control = await realpath(resolve(root, '.local/edge/ssh-control'));
if (
  relative(resolve(root, '.local/edge'), control).startsWith('..') ||
  !(await stat(control)).isSocket()
)
  throw new Error(
    'An authenticated checkout-local SSH control socket is required',
  );
const ssh = [
  '-S',
  control,
  '-p',
  String(target.port),
  '-o',
  'StrictHostKeyChecking=yes',
  'root@' + target.host,
];
function remote(script, capture = false) {
  return execFileSync('ssh', [...ssh, 'sh', '-s'], {
    cwd: root,
    input: script,
    stdio: ['pipe', capture ? 'pipe' : 'inherit', 'inherit'],
    encoding: 'utf8',
  });
}
if (args[1] === 'apply-ouba') {
  const { installOuba } = await import('./edge-ouba.mjs');
  await installOuba(root, ssh, remote);
  process.exit(0);
}
if (args[1] === 'diagnose') {
  remote(`set -eu
systemctl show nginx -p Result -p ActiveState -p SubState -p ExecMainStatus -p ActiveEnterTimestamp -p InactiveEnterTimestamp
systemctl is-enabled nginx hulaquan-origin-refresh.timer certbot.timer || true
ss -lnpt '( sport = :80 or sport = :443 )'
journalctl -u nginx -n 150 --no-pager | grep -E 'emerg|Failed to start|failed with result|Starting A high|Stopping A high' | tail -15
ls -l /etc/nginx/conf.d /etc/letsencrypt/live
for name in hulaquan ouba; do
  cert="/etc/letsencrypt/live/$name-edge/fullchain.pem"
  if [ -f "$cert" ]; then openssl x509 -in "$cert" -noout -dates -subject; fi
done
df -h /
nginx -t
`);
  process.exit(0);
}
if (args[1] === 'restore') {
  remote(`set -eu
nginx -t
systemctl start nginx
systemctl is-active nginx
`);
  process.exit(0);
}
if (args[1] === 'probe-transport') {
  const { transportProbeScript } = await import('./edge-transport-probe.mjs');
  const report = JSON.parse(remote(transportProbeScript, true));
  await writeFile(
    resolve(root, '.local/edge/download-transport.json'),
    JSON.stringify(report, null, 2) + '\n',
    { mode: 0o600 },
  );
  console.log(JSON.stringify(report, null, 2));
} else if (args[1] === 'test-download-cache') {
  const { apkCacheTestScript } = await import('./edge-apk-cache-test.mjs');
  const files = Object.fromEntries(
    await Promise.all(
      ['proxy-common.conf', 'apk-cache.conf', 'apk-locations.conf'].map(
        async (name) => [
          name,
          await readFile(resolve(root, 'infra/edge', name), 'utf8'),
        ],
      ),
    ),
  );
  const report = JSON.parse(remote(apkCacheTestScript(files), true));
  await writeFile(
    resolve(root, '.local/edge/apk-cache-test.json'),
    JSON.stringify(report, null, 2) + '\n',
    { mode: 0o600 },
  );
  console.log(JSON.stringify(report, null, 2));
} else if (args[1] === 'probe-downloads') {
  const { downloadProbeScript } = await import('./edge-download-probe.mjs');
  const response = await fetch(
    'https://api.hulaquan.tv/api/v1/app-updates/check?versionCode=1&sdk=36&channel=direct_android',
    { signal: AbortSignal.timeout(20_000) },
  );
  if (!response.ok) throw new Error('Published APK lookup failed');
  const { update } = await response.json();
  if (!update) throw new Error('No published Android APK');
  const report = JSON.parse(remote(downloadProbeScript(update), true));
  await writeFile(
    resolve(root, '.local/edge/apk-download-connectivity.json'),
    JSON.stringify(report, null, 2) + '\n',
    { mode: 0o600 },
  );
  console.log(JSON.stringify(report, null, 2));
} else if (args[1] === 'probe-services') {
  const { serviceProbeScript } = await import('./edge-service-probe.mjs');
  const report = JSON.parse(remote(serviceProbeScript, true));
  if (report.ipv4 !== target.host)
    throw new Error('Unexpected edge egress address; report not accepted');
  const file = resolve(root, '.local/edge/service-connectivity.json');
  await writeFile(file, JSON.stringify(report, null, 2) + '\n', {
    mode: 0o600,
  });
  console.log(JSON.stringify(report, null, 2));
  console.log('Read-only connectivity report saved to ' + file);
} else {
  if (args[1] === 'apply') {
    const secret = await readFile(
      resolve(root, '.local/edge/secret.conf'),
      'utf8',
    );
    if (!/^proxy_set_header X-Gateway-Secret "[a-f0-9]{64}";\n$/.test(secret))
      throw new Error('Invalid runtime proxy secret file');
    const staging = '/root/hulaquan-edge/stage-' + Date.now();
    remote('set -eu\numask 077\nmkdir -p ' + staging + '\n');
    const files = [
      'hulaquan.conf',
      'proxy.conf',
      'proxy-common.conf',
      'apk-cache.conf',
      'apk-locations.conf',
      'refresh-origin.sh',
      'hulaquan-origin-refresh.service',
      'hulaquan-origin-refresh.timer',
    ].map((name) => resolve(root, 'infra/edge', name));
    execFileSync(
      'scp',
      [
        '-o',
        'ControlPath=' + control,
        '-o',
        'StrictHostKeyChecking=yes',
        '-P',
        String(target.port),
        ...files,
        resolve(root, '.local/edge/secret.conf'),
        'root@' + target.host + ':' + staging + '/',
      ],
      { cwd: root, stdio: 'inherit' },
    );
    remote(`set -eu
umask 077
stage=${staging}
cp -a /etc/nginx/hulaquan "$stage/before"
install -m 600 "$stage/hulaquan.conf" /etc/nginx/hulaquan/main.conf
install -m 600 "$stage/proxy.conf" /etc/nginx/hulaquan/proxy.conf
install -m 600 "$stage/proxy-common.conf" /etc/nginx/hulaquan/proxy-common.conf
install -m 600 "$stage/apk-cache.conf" /etc/nginx/hulaquan/apk-cache.conf
install -m 600 "$stage/apk-locations.conf" /etc/nginx/hulaquan/apk-locations.conf
install -d -m 700 -o www-data -g www-data /var/cache/nginx/hulaquan-apk
install -m 600 "$stage/secret.conf" /etc/nginx/hulaquan/secret.conf
if ! /usr/sbin/nginx -t; then
  cp -a "$stage/before/." /etc/nginx/hulaquan/
  exit 1
fi
install -m 700 "$stage/refresh-origin.sh" /usr/local/sbin/hulaquan-origin-refresh
install -m 644 "$stage/hulaquan-origin-refresh.service" "$stage/hulaquan-origin-refresh.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl reload nginx
systemctl enable --now hulaquan-origin-refresh.timer
`);
  }
  remote(
    'set -eu\nnginx -t\nsystemctl is-active nginx\nsystemctl is-enabled nginx hulaquan-origin-refresh.timer certbot.timer\n',
  );
  console.log(
    'Edge configuration and services verified; no workspace source was uploaded.',
  );
}
