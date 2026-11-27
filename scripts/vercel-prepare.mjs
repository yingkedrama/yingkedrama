import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { createVercelDaemonContext } from './vercel-context.mjs';
const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const args = process.argv.slice(3).filter((value) => value !== '--');
const service = args[0] === '--service' ? args[1] : undefined;
const region = args[2] === '--region' ? args[3] : 'iad1';
if (
  !['media-worker', 'payments'].includes(service) ||
  ![2, 4].includes(args.length) ||
  (args.length === 4 && args[2] !== '--region')
)
  throw new Error(
    'Usage: pnpm infra:vercel --service media-worker|payments [--region iad1]',
  );
const parent = join(root, '.local/vercel');
await mkdir(parent, { recursive: true, mode: 0o700 });
const directory = await mkdtemp(join(parent, service + '-'));
const report = await createVercelDaemonContext(
  root,
  directory,
  service,
  region,
);
await writeFile(
  join(directory, 'context-report.json'),
  JSON.stringify(report, null, 2),
);
console.log('Prepared isolated Vercel daemon source: ' + directory);
console.log(
  'No upload, deployment or infrastructure mutation was performed. Configure this project’s runtime secrets before deploying.',
);
