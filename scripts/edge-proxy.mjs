import { readFile, realpath, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { isIP } from 'node:net';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(3).filter((value) => value !== '--');
if (
  args.length !== 2 ||
  args[0] !== '--action' ||
  !['apply', 'check'].includes(args[1])
)
  throw new Error('Usage: pnpm infra:edge --action apply|check');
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
function remote(script) {
  execFileSync('ssh', [...ssh, 'sh', '-s'], {
    cwd: root,
    input: script,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
}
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
