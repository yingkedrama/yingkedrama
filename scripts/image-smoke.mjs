import { spawnSync } from 'node:child_process';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { prepareLeaseSmoke } from './gateway-lease-smoke.mjs';
export async function smokeImage({
  root,
  project,
  service,
  image,
  platformIngress = false,
}) {
  if (
    !['api', 'admin', 'media-worker', 'gateway', 'migration'].includes(
      service,
    ) ||
    image !== project + '/' + service + ':local'
  )
    throw new Error('Image outside checkout scope');
  const temporary = await mkdtemp(join(tmpdir(), project + '-smoke-'));
  const name = project + '-image-' + service + '-' + Date.now();
  let created = false;
  let leaseSmoke;
  const docker = (args, capture = false) => {
    const r = spawnSync('docker', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    if (r.status !== 0)
      throw new Error(
        'Image smoke command failed: ' + (r.stderr ?? '').slice(0, 1200),
      );
    return (
      (r.stdout ?? '') + (args[0] === 'logs' ? (r.stderr ?? '') : '')
    ).trim();
  };
  try {
    process.loadEnvFile(join(root, '.env.local'));
    const selected =
      service === 'migration'
        ? ['DATABASE_URL']
        : service === 'api'
          ? [
              'DATABASE_URL',
              'REDIS_URL',
              'CACHE_NAMESPACE',
              'BULLMQ_PREFIX',
              'ADMIN_ORIGIN',
              'ADMIN_USERNAME',
              'ADMIN_PASSWORD',
              'SESSION_SECRET',
              'S3_ENDPOINT',
              'S3_PUBLIC_ENDPOINT',
              'S3_REGION',
              'S3_ACCESS_KEY_ID',
              'S3_SECRET_ACCESS_KEY',
              'S3_BUCKET_ORIGINALS',
              'S3_BUCKET_MEDIA',
              'S3_FORCE_PATH_STYLE',
            ]
          : service === 'media-worker'
            ? [
                'DATABASE_URL',
                'REDIS_URL',
                'CACHE_NAMESPACE',
                'BULLMQ_PREFIX',
                'S3_ENDPOINT',
                'S3_REGION',
                'S3_ACCESS_KEY_ID',
                'S3_SECRET_ACCESS_KEY',
                'S3_BUCKET_ORIGINALS',
                'S3_BUCKET_MEDIA',
                'S3_FORCE_PATH_STYLE',
              ]
            : [];
    const env = {
      NODE_ENV: 'production',
      ...(service === 'migration' ? { DB_MIGRATION_TARGET: 'external' } : {}),
      SERVICE_ROLE: service === 'media-worker' ? 'worker' : service,
      API_HOST: '0.0.0.0',
      API_PORT: '4017',
      API_INTERNAL_URL: 'http://api:4017',
      MEDIA_PUBLIC_BASE_URL: 'https://media.example.invalid',
      TRUSTED_PROXY_CIDRS: '172.16.0.0/12',
      HOSTNAME: '0.0.0.0',
      PORT: '3000',
    };
    for (const key of selected) {
      const value = process.env[key];
      if (!value) throw new Error('Missing local smoke configuration: ' + key);
      if (
        [
          'DATABASE_URL',
          'REDIS_URL',
          'S3_ENDPOINT',
          'S3_PUBLIC_ENDPOINT',
        ].includes(key)
      ) {
        const url = new URL(value);
        url.hostname =
          key === 'DATABASE_URL'
            ? 'postgres'
            : key === 'REDIS_URL'
              ? 'redis'
              : 'minio';
        url.port =
          key === 'DATABASE_URL'
            ? '5432'
            : key === 'REDIS_URL'
              ? '6379'
              : '9000';
        env[key] = url.href;
      } else env[key] = value;
    }
    const args = [
      'run',
      '--detach',
      '--name',
      name,
      '--label',
      'shortvideo.checkout=' + project,
      '--network',
      project + '_default',
      '--read-only',
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,size=128m',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--memory',
      '512m',
      '--cpus',
      '1',
      '--pids-limit',
      '128',
    ];
    if (service === 'gateway')
      args.push('--add-host', 'api:127.0.0.1', '--add-host', 'admin:127.0.0.1');
    if (service === 'gateway' || service === 'admin' || service === 'api')
      args.push(
        '--publish',
        '127.0.0.1::' +
          (service === 'gateway' ? 8080 : service === 'admin' ? 3000 : 4017),
      );
    if (['gateway', 'api', 'media-worker'].includes(service)) {
      const ingress = process.env.GATEWAY_AUTH_SECRET_FILE;
      if (!ingress) throw new Error('Run pnpm infra:env');
      if (service === 'gateway' && platformIngress) {
        env.VERCEL = '1';
        env.GATEWAY_PLATFORM = 'vercel';
        env.RUNTIME_SECRETS_FROM_ENV = 'vercel';
        env.GATEWAY_AUTH_SECRET = (await readFile(ingress, 'utf8')).trim();
        env.GATEWAY_RELAY_IPV4 = '198.51.100.10';
      } else {
        const copy = join(temporary, 'gateway-secret');
        await writeFile(copy, await readFile(ingress), { mode: 0o444 });
        args.push(
          '--mount',
          'type=bind,src=' + copy + ',dst=/run/secrets/gateway-secret,readonly',
        );
        env.GATEWAY_AUTH_SECRET_FILE = '/run/secrets/gateway-secret';
      }
    }
    if (service === 'api' || service === 'media-worker') {
      const keyring = process.env.MEDIA_KEYRING_FILE;
      if (!keyring) throw new Error('Run pnpm infra:env');
      const copy = join(temporary, 'media-keyring');
      await writeFile(copy, await readFile(keyring), { mode: 0o444 });
      args.push(
        '--mount',
        'type=bind,src=' + copy + ',dst=/run/secrets/media-keyring,readonly',
      );
      env.MEDIA_KEYRING_FILE = '/run/secrets/media-keyring';
    }
    if (service === 'gateway' && !platformIngress)
      leaseSmoke = await prepareLeaseSmoke({
        docker,
        image,
        project,
        temporary,
        args,
        env,
      });
    const envfile = join(temporary, 'runtime.env');
    await writeFile(
      envfile,
      Object.entries(env)
        .map(([k, v]) => k + '=' + v)
        .join('\n'),
      { mode: 0o600 },
    );
    args.push('--env-file', envfile, image);
    docker(args, true);
    created = true;
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      const status = docker(
        ['inspect', '--format', '{{.State.Running}}', name],
        true,
      );
      if (service === 'migration') {
        if (status !== 'true') {
          if (
            docker(
              ['inspect', '--format', '{{.State.ExitCode}}', name],
              true,
            ) !== '0'
          )
            throw new Error('Migration target failed');
          ready = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      if (status !== 'true')
        throw new Error(
          'Image exited during startup: ' +
            docker(['logs', name], true).slice(-1500),
        );
      if (service === 'media-worker')
        ready = docker(['logs', name], true).includes('Media worker ready');
      else {
        const port =
          service === 'gateway' ? 8080 : service === 'admin' ? 3000 : 4017;
        let mapping = '';
        try {
          mapping = docker(['port', name, String(port)], true);
        } catch {}
        const match = /^127\.0\.0\.1:(\d+)$/.exec(mapping);
        if (match)
          try {
            const response = await fetch(
              'http://127.0.0.1:' +
                match[1] +
                (service === 'admin' ? '/' : '/health'),
              { signal: AbortSignal.timeout(1000) },
            );
            ready = response.status === 200;
          } catch {}
      }
      if (ready) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!ready) throw new Error('Image startup did not become ready');
    if (leaseSmoke)
      await leaseSmoke.check(docker(['port', name, '8080'], true));
    if (service === 'gateway' && platformIngress) {
      const mapping = docker(['port', name, '8080'], true);
      if (!/^127\.0\.0\.1:\d+$/.test(mapping))
        throw new Error('Unexpected gateway mapping');
      const target = 'http://' + mapping + '/internal/probe';
      const cases = [
        [{}, 503],
        [
          {
            'x-forwarded-for': '192.0.2.1',
            'x-gateway-client-ip': '192.0.2.1',
          },
          503,
        ],
        [{ 'x-vercel-forwarded-for': '999.1.2.3' }, 503],
        [{ 'x-vercel-forwarded-for': '192.0.2.1, 192.0.2.2' }, 503],
        [{ 'x-vercel-forwarded-for': '192.0.2.1' }, 404],
        [{ 'x-vercel-forwarded-for': '2001:db8::' }, 404],
        [{ 'x-vercel-forwarded-for': '::ffff:192.0.2.1' }, 404],
        [{ 'x-vercel-forwarded-for': '198.51.100.10' }, 503],
        [
          {
            'x-vercel-forwarded-for': '198.51.100.10',
            'x-gateway-secret': 'forged',
            'x-gateway-client-ip': '192.0.2.1',
          },
          503,
        ],
        ...['192.0.2.1', '2001:db8::1'].map((ip) => [
          {
            'x-vercel-forwarded-for': '198.51.100.10',
            'x-gateway-secret': env.GATEWAY_AUTH_SECRET,
            'x-gateway-client-ip': ip,
          },
          404,
        ]),
        [
          {
            'x-vercel-forwarded-for': '198.51.100.10',
            'x-gateway-secret': env.GATEWAY_AUTH_SECRET,
            'x-gateway-client-ip': '192.0.2.1,192.0.2.2',
          },
          503,
        ],
      ];
      for (const [headers, expected] of cases) {
        const response = await fetch(target, {
          headers,
          signal: AbortSignal.timeout(1000),
        });
        await response.body?.cancel();
        if (response.status !== expected)
          throw new Error('Platform ingress IP validation failed');
      }
    }
  } finally {
    if (created) {
      docker(['stop', '--time', '15', name], true);
      docker(['rm', name], true);
    }
    try {
      await leaseSmoke?.clean();
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  if (service === 'gateway' && !platformIngress)
    await smokeImage({ root, project, service, image, platformIngress: true });
}
