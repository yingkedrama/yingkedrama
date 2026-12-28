import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const origins = {
  '425c77406dde10b4.vercel-dns-017.com': '804e6ee61dc72ae3.vercel-dns-016.com',
  'fe0dcbf27c51ac44.vercel-dns-017.com': '46168372383b3a9c.vercel-dns-016.com',
  'a8d9b0ddd8a79148.vercel-dns-017.com': 'b2d376b29cb1086e.vercel-dns-016.com',
  'f97eb7291cb44d57.vercel-dns-017.com': 'fed59d5db786d238.vercel-dns-016.com',
  'ac33aa0d1bea58d1.vercel-dns-016.com': 'fd78d6e316496cde.vercel-dns-016.com',
};

export function oubaConfig(source) {
  let config = source
    .replace(/upstream edge_creator_alias \{[^}]*\}/, '')
    .replace('  hulaquan.tv edge_creator;\n', '')
    .replace('edge_creator_alias;', 'edge_creator;')
    .replace('server_name hulaquan.tv ', 'server_name ')
    .replace(
      'server_name _;',
      'server_name api.oouba.tv admin.oouba.tv creator.oouba.tv media.oouba.tv app.oouba.tv;',
    )
    .replaceAll(' default_server', '')
    .replaceAll('hulaquan.tv', 'oouba.tv')
    .replaceAll('hulaquan', 'ouba')
    .replaceAll('Hulaquan', 'Ouba')
    .replaceAll('edge_', 'ouba_edge_')
    .replaceAll(
      'proxy_cache_key $ouba_edge_apk_resource;',
      'proxy_cache_key "ouba:$ouba_edge_apk_resource";',
    );
  for (const [from, to] of Object.entries(origins))
    config = config.replaceAll(from, to);
  if (
    /hulaquan|default_server|edge_creator_alias/i.test(config) ||
    [...config.matchAll(/([a-z0-9.-]+\.vercel-dns-\d+\.com)/g)].some(
      (m) => !Object.values(origins).includes(m[1]),
    )
  )
    throw Error('Unexpected origin in Ouba proxy');
  return config;
}

export async function installOuba(root, ssh, remote) {
  const env = JSON.parse(
    await readFile(
      resolve(root, '.local/cloud/ouba/gateway/production.json'),
      'utf8',
    ),
  );
  if (
    !/^[a-f0-9]{64}$/.test(env.GATEWAY_AUTH_SECRET) ||
    env.API_UPSTREAM_HOST !== 'ouba-api.vercel.app' ||
    !ssh.includes('root@' + env.GATEWAY_RELAY_IPV4)
  )
    throw Error('Invalid Ouba gateway configuration');
  const stage = '/root/ouba-edge/stage-' + Date.now();
  remote('set -eu\numask 077\nmkdir -p ' + stage + '\n');
  for (const name of [
    'hulaquan.conf',
    'proxy-common.conf',
    'proxy.conf',
    'apk-cache.conf',
    'apk-locations.conf',
    'refresh-origin.sh',
    'hulaquan-origin-refresh.service',
    'hulaquan-origin-refresh.timer',
    'secret.conf',
  ]) {
    const input =
      name === 'secret.conf'
        ? 'proxy_set_header X-Gateway-Secret "' +
          env.GATEWAY_AUTH_SECRET +
          '";\n'
        : oubaConfig(await readFile(resolve(root, 'infra/edge', name), 'utf8'));
    const dest =
      name === 'hulaquan.conf' ? 'main.conf' : name.replace('hulaquan', 'ouba');
    execFileSync('ssh', [...ssh, 'umask 077; cat > ' + stage + '/' + dest], {
      input,
      stdio: ['pipe', 'ignore', 'inherit'],
    });
  }
  remote(`set -eu
umask 077
stage=${stage}
test -s /etc/letsencrypt/live/ouba-edge/fullchain.pem
test -s /etc/letsencrypt/live/ouba-edge/privkey.pem
if cmp -s "$stage/secret.conf" /etc/nginx/hulaquan/secret.conf; then exit 1; fi
if [ -d /etc/nginx/ouba ]; then cp -a /etc/nginx/ouba "$stage/before"; fi
install -d -m 700 /etc/nginx/ouba
install -d -m 700 -o www-data -g www-data /var/cache/nginx/ouba-apk
link=/etc/nginx/conf.d/ouba.conf
if [ -e "$link" ];then test "$(readlink "$link")" = /etc/nginx/ouba/main.conf;else ln -s /etc/nginx/ouba/main.conf "$link"; fi
install -m 600 "$stage"/*.conf /etc/nginx/ouba/
if ! nginx -t || ! systemctl reload nginx; then
 if [ -d "$stage/before" ];then cp -a "$stage/before/." /etc/nginx/ouba/;else unlink "$link";fi
 exit 1
fi
install -m 700 "$stage/refresh-origin.sh" /usr/local/sbin/ouba-origin-refresh
install -m 644 "$stage/ouba-origin-refresh.service" "$stage/ouba-origin-refresh.timer" /etc/systemd/system/
install -d /etc/systemd/system/nginx.service.d
printf '[Service]\\nRestart=on-failure\\nRestartSec=30s\\n' > "$stage/edge-retry.conf"
install -m 644 "$stage/edge-retry.conf" /etc/systemd/system/nginx.service.d/edge-retry.conf
systemctl daemon-reload
systemctl enable --now ouba-origin-refresh.timer
systemctl show nginx -p Restart -p RestartUSec
systemctl is-active nginx ouba-origin-refresh.timer hulaquan-origin-refresh.timer certbot.timer
`);
}
