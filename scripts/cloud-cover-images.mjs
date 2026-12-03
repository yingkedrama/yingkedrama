import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  args: process.argv.slice(3),
  options: { apply: { type: 'boolean' }, after: { type: 'string' } },
});
const { cron } = JSON.parse(
  await readFile(
    new URL('../.local/cloud/production-secrets.json', import.meta.url),
    'utf8',
  ),
);
if (typeof cron !== 'string' || cron.length < 32)
  throw new Error('Missing cloud maintenance credentials.');
const url = new URL(
  'https://api.hulaquan.tv/internal/maintenance/cover-images',
);
if (values.after !== undefined) url.searchParams.set('after', values.after);
const response = await fetch(url, {
  method: values.apply ? 'POST' : 'GET',
  headers: { authorization: 'Bearer ' + cron },
  redirect: 'error',
  signal: AbortSignal.timeout(55_000),
});
if (!response.ok && response.status !== 503)
  throw new Error('Cloud cover backfill returned HTTP ' + response.status);
const result = await response.json();
if (!Number.isInteger(result.selected) || !Array.isArray(result.failed))
  throw new Error('Cloud cover backfill returned an unexpected report.');
console.log(JSON.stringify(result));
if (!response.ok || result.failed.length) process.exitCode = 1;
