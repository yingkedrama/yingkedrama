import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createContext } from './image-context.mjs';

export async function createVercelDaemonContext(
  root,
  destination,
  service,
  region = 'iad1',
) {
  if (
    !['media-worker', 'payments'].includes(service) ||
    !/^[a-z]{3}[1-9]$/.test(region)
  )
    throw new Error('Invalid daemon service or region');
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
          requests: { memory: service === 'payments' ? '1Gi' : '4Gi' },
        },
        terminationGracePeriodSeconds: 60,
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
  return { service, region, files };
}
