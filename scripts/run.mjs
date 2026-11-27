import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const file = `${root}.env.local`;
if (existsSync(file)) process.loadEnvFile(file);
const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error('Missing command');
if (args.includes('--test')) {
  const scope = 'test-' + randomUUID();
  if (process.env.CACHE_NAMESPACE) process.env.CACHE_NAMESPACE += ':' + scope;
  if (process.env.BULLMQ_PREFIX) process.env.BULLMQ_PREFIX += '-' + scope;
}
if (process.cwd().endsWith('/apps/media-worker'))
  process.env.SERVICE_ROLE = 'worker';
if (args.includes('scripts/payment-worker.ts'))
  process.env.SERVICE_ROLE = 'payments';
const child = spawn(command, args, { stdio: 'inherit', env: process.env });
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
