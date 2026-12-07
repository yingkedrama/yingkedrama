import { execFileSync } from 'node:child_process';
import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = resolve(root, '.local/personal-vpn');
const args = process.argv.slice(3).filter((value) => value !== '--');
const actions = [
  'inspect',
  'deploy',
  'status',
  'diagnose',
  'test-tunnel',
  'probe-services',
  'speed-test',
  'client-speed-test',
];
if (args.length !== 2 || args[0] !== '--action' || !actions.includes(args[1]))
  throw new Error(
    'Usage: pnpm infra:vpn --action inspect|deploy|status|diagnose|test-tunnel|probe-services|speed-test|client-speed-test',
  );
const target = JSON.parse(
  await readFile(resolve(directory, 'target.json'), 'utf8'),
);
if (
  isIP(target.host) !== 4 ||
  !Number.isInteger(target.port) ||
  target.port < 1 ||
  target.port > 65535
)
  throw new Error('Invalid personal VPN host or SSH port');
const control = await realpath(resolve(directory, 'ssh-control'));
if (
  relative(directory, control).startsWith('..') ||
  !(await stat(control)).isSocket()
)
  throw new Error('An authenticated private SSH control socket is required');
const ssh = [
  '-T',
  '-S',
  control,
  '-p',
  String(target.port),
  '-o',
  'UserKnownHostsFile=' + resolve(directory, 'known_hosts'),
  '-o',
  'StrictHostKeyChecking=yes',
  '-o',
  'BatchMode=yes',
  '-o',
  'ServerAliveInterval=10',
  '-o',
  'ServerAliveCountMax=3',
  'root@' + target.host,
];
function remote(script, capture = false) {
  return execFileSync('ssh', [...ssh, 'sh', '-s'], {
    cwd: root,
    input: script,
    encoding: 'utf8',
    stdio: ['pipe', capture ? 'pipe' : 'inherit', 'inherit'],
  });
}
if (args[1] === 'test-tunnel') {
  execFileSync(
    'ssh',
    [
      ...ssh.slice(0, -1),
      '-O',
      'forward',
      '-L',
      '127.0.0.1:18443:127.0.0.1:8443',
      ssh.at(-1),
    ],
    { cwd: root, stdio: 'inherit' },
  );
  console.log('Temporary loopback-only diagnostic forward on 127.0.0.1:18443');
} else if (args[1] === 'inspect') {
  remote(`set -eu
hostname
uname -m
head -n 5 /etc/os-release
df -h /
ss -lntup
if command -v ufw >/dev/null; then ufw status; fi
if command -v iptables >/dev/null; then iptables -S; fi
`);
} else if (args[1] === 'deploy') {
  // Only reviewed, checkout-local VPN files; no application or environment files.
  const names = [
    'sing-box.tar.gz',
    'release.json',
    'server.json',
    'personal-vpn.service',
    'deploy.sh',
  ];
  const files = [];
  for (const name of names) {
    const path = resolve(directory, name);
    if ((await realpath(path)) !== path || !(await stat(path)).isFile())
      throw new Error('Invalid VPN deployment file');
    files.push(path);
  }
  const staging = '/root/personal-vpn-stage-' + Date.now();
  remote('set -eu\numask 077\nmkdir -p ' + staging + '\n');
  execFileSync(
    'scp',
    [
      '-o',
      'ControlPath=' + control,
      '-o',
      'UserKnownHostsFile=' + resolve(directory, 'known_hosts'),
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'BatchMode=yes',
      '-P',
      String(target.port),
      ...files,
      'root@' + target.host + ':' + staging + '/',
    ],
    { cwd: root, stdio: 'inherit' },
  );
  remote('set -eu\ncd ' + staging + '\nsh ./deploy.sh\n');
} else if (args[1] === 'diagnose') {
  remote(`export SYSTEMD_PAGER=cat
systemctl --version | head -n 2
systemctl show personal-vpn -p LoadState -p LoadError -p FragmentPath -p User -p Result -p ActiveState
sed -n '1,45p' /etc/systemd/system/personal-vpn.service
journalctl -u personal-vpn --no-pager -n 15
`);
} else if (args[1] === 'status') {
  remote(`set -eu
systemctl is-active personal-vpn
systemctl is-enabled personal-vpn
systemctl show personal-vpn -p User -p MemoryCurrent -p NRestarts
/usr/local/lib/personal-vpn/sing-box version | head -n 2
ss -lntup | grep -E ':(443|8443)\\b' || true
stat -c '%a %U:%G %n' /etc/personal-vpn/server.json
`);
} else if (args[1] === 'client-speed-test') {
  const started = performance.now();
  let bytes = 0;
  let complete = false;
  try {
    const payload = execFileSync('ssh', [...ssh, 'sh', '-s'], {
      cwd: root,
      input: 'head -c 1048576 /dev/urandom\n',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 2 * 1024 * 1024,
      timeout: 20_000,
    });
    bytes = payload.length;
    complete = bytes === 1048576;
  } catch (error) {
    if (Buffer.isBuffer(error.stdout)) bytes = error.stdout.length;
  }
  const seconds = (performance.now() - started) / 1000;
  const report = {
    checked_at: new Date().toISOString(),
    method: 'Existing authenticated SSH connection; 1 MiB random server output',
    direction: 'server_to_this_computer',
    bytes,
    seconds,
    complete,
    download_mbps: (bytes * 8) / seconds / 1_000_000,
    limits:
      'A single SSH stream, including setup time; not a Shadowsocks test.',
  };
  await writeFile(
    resolve(directory, 'client-ssh-speed-test.json'),
    JSON.stringify(report, null, 2) + '\n',
    { mode: 0o600 },
  );
  console.log(JSON.stringify(report, null, 2));
} else if (args[1] === 'speed-test') {
  const { speedTestScript } = await import('./personal-vpn-speed.mjs');
  const report = JSON.parse(remote(speedTestScript, true));
  await writeFile(
    resolve(directory, 'server-speed-test.json'),
    JSON.stringify(report, null, 2) + '\n',
    { mode: 0o600 },
  );
  console.log(JSON.stringify(report, null, 2));
} else {
  const { serviceProbeScript } = await import('./edge-service-probe.mjs');
  const report = JSON.parse(remote(serviceProbeScript, true));
  if (report.ipv4 !== target.host)
    throw new Error('Unexpected personal VPN egress address');
  await writeFile(
    resolve(directory, 'service-connectivity.json'),
    JSON.stringify(report, null, 2) + '\n',
    { mode: 0o600 },
  );
  console.log(JSON.stringify(report, null, 2));
}
