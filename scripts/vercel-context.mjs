import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createContext } from './image-context.mjs';

export async function createVercelDaemonContext(
  root,
  destination,
  service,
  region = 'sin1',
  profile = 'standard',
) {
  if (
    !['media-worker', 'payments'].includes(service) ||
    region !== 'sin1' ||
    !['standard', 'hobby', 'pro'].includes(profile)
  )
    throw new Error('Invalid daemon service, region or profile');
  const context = join(destination, 'worker');
  const files = await createContext(
    root,
    context,
    service === 'payments' ? 'api' : service,
  );
  let dockerfile = await readFile(
    join(context, 'infra/images/server.Dockerfile'),
    'utf8',
  );
  dockerfile +=
    '\nENV RUNTIME_SECRETS_FROM_ENV=vercel SERVICE_ROLE=' +
    (service === 'payments' ? 'payments' : 'worker') +
    '\n';
  if (service === 'payments') dockerfile += 'CMD ["node","payments.mjs"]\n';
  if (service === 'media-worker' && profile === 'hobby')
    dockerfile += 'ENV FFMPEG_THREADS=1\n';
  if (service === 'media-worker' && profile === 'pro')
    dockerfile += 'ENV FFMPEG_THREADS=1 MEDIA_WORKER_CONCURRENCY=4\n';
  await writeFile(join(context, 'Dockerfile'), dockerfile);
  const name = service === 'payments' ? 'payments' : 'media-worker';
  const config = {
    $schema: 'https://openapi.vercel.sh/vercel.json',
    framework: null,
    installCommand: '',
    buildCommand: '',
    outputDirectory: 'public',
    daemons: {
      [name]: {
        root: 'worker',
        entrypoint: 'Dockerfile',
        instances: { [region]: 1 },
        resources: {
          requests: {
            memory:
              service === 'payments'
                ? '1Gi'
                : profile === 'hobby'
                  ? '2Gi'
                  : profile === 'pro'
                    ? '8Gi'
                    : '4Gi',
          },
        },
        terminationGracePeriodSeconds: service === 'media-worker' ? 3600 : 60,
      },
    },
  };
  await mkdir(join(destination, 'public'), { recursive: true });
  await writeFile(
    join(destination, 'public/index.html'),
    '<!doctype html><title>Yingke worker</title><p>Background service</p>',
  );
  await writeFile(
    join(destination, 'vercel.json'),
    JSON.stringify(config, null, 2) + '\n',
  );
  await writeFile(
    join(destination, '.vercelignore'),
    '.env*\n**/*.pem\n**/*.key\n**/node_modules\n**/.git\n**/*.map\n',
  );
  return { service, region, profile, files };
}

export async function createVercelGatewayContext(
  root,
  destination,
  region = 'sin1',
) {
  if (region !== 'sin1') throw new Error('Invalid service region');
  const context = join(destination, 'gateway');
  const files = await createContext(root, context, 'gateway');
  const dockerfile = await readFile(
    join(context, 'infra/images/gateway.Dockerfile'),
    'utf8',
  );
  await writeFile(
    join(context, 'Dockerfile'),
    dockerfile +
      '\nENV GATEWAY_PLATFORM=vercel RUNTIME_SECRETS_FROM_ENV=vercel\n',
  );
  const config = {
    $schema: 'https://openapi.vercel.sh/vercel.json',
    regions: [region],
    env: { PORT: '8080' },
    services: {
      gateway: {
        root: 'gateway',
        runtime: 'container',
        entrypoint: 'Dockerfile',
      },
    },
    rewrites: [{ source: '/(.*)', destination: { service: 'gateway' } }],
  };
  await writeFile(
    join(destination, 'vercel.json'),
    JSON.stringify(config, null, 2) + '\n',
  );
  await writeFile(
    join(destination, '.vercelignore'),
    '.env*\n**/*.pem\n**/*.key\n**/node_modules\n**/.git\n**/*.map\n',
  );
  return { service: 'gateway', region, files };
}

export async function createVercelFunctionContext(root, destination, service) {
  if (!['api', 'admin', 'creator'].includes(service))
    throw new Error('Invalid Vercel function service');
  const files = await createContext(root, destination, service, {
    deployment: 'vercel',
  });
  await writeFile(
    join(destination, '.vercelignore'),
    '**/.env*\n**/*.pem\n**/*.key\n**/node_modules\n**/.git\n**/*.map\n',
  );
  return { service, kind: 'functions', files };
}
