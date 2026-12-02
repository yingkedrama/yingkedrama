import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import {
  createVercelDaemonContext,
  createVercelGatewayContext,
  createVercelFunctionContext,
} from './vercel-context.mjs';
const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const args = process.argv.slice(3).filter((value) => value !== '--');
const options = new Map();
for (let i = 0; i < args.length; i += 2) {
  const name = args[i],
    value = args[i + 1];
  if (
    !['--service', '--region', '--profile'].includes(name) ||
    !value ||
    value.startsWith('--') ||
    options.has(name)
  )
    throw new Error('Invalid or duplicate Vercel preparation option');
  options.set(name, value);
}
const service = options.get('--service');
const region =
  options.get('--region') ?? (service === 'gateway' ? 'hkg1' : 'iad1');
const profile = options.get('--profile') ?? 'standard';
if (
  !['api', 'admin', 'media-worker', 'payments', 'gateway'].includes(service) ||
  !['standard', 'hobby'].includes(profile)
)
  throw new Error(
    'Usage: pnpm infra:vercel --service api|admin|media-worker|payments|gateway [--region iad1] [--profile standard|hobby]',
  );
const parent = join(root, '.local/vercel');
await mkdir(parent, { recursive: true, mode: 0o700 });
const directory = await mkdtemp(join(parent, service + '-'));
const report =
  service === 'api' || service === 'admin'
    ? await createVercelFunctionContext(root, directory, service)
    : service === 'gateway'
      ? await createVercelGatewayContext(root, directory, region)
      : await createVercelDaemonContext(
          root,
          directory,
          service,
          region,
          profile,
        );
await writeFile(
  join(directory, 'context-report.json'),
  JSON.stringify(report, null, 2),
);
console.log('Prepared isolated Vercel service source: ' + directory);
if (profile === 'hobby' && ['media-worker', 'payments'].includes(service))
  console.log(
    'Hobby quotas apply across the team; idle daemons consume memory-hours and stop when the free quota is exhausted.',
  );
console.log(
  'No upload, deployment or infrastructure mutation was performed. Configure this project’s runtime secrets before deploying.',
);
