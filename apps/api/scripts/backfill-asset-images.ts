import { parseArgs } from 'node:util';
import { pool } from '@shortvideo/database';
import { uuid } from '@shortvideo/contracts';
import { env } from '@shortvideo/runtime';
import { backfillAssetImages } from '../src/services/asset-image-backfill';

const { values } = parseArgs({
  options: {
    apply: { type: 'boolean' },
    external: { type: 'boolean' },
    after: { type: 'string' },
  },
});
const after = values.after === undefined ? null : uuid.parse(values.after);
const localHosts = ['localhost', '127.0.0.1'];
if (
  values.apply &&
  !values.external &&
  (!localHosts.includes(new URL(env.DATABASE_URL).hostname) ||
    !localHosts.includes(new URL(env.S3_ENDPOINT).hostname))
)
  throw new Error(
    'Pass --external to apply against a managed database or storage.',
  );

try {
  const result = await backfillAssetImages(after, values.apply ?? false, 25);
  console.log(JSON.stringify(result));
  if (result.failed.length) process.exitCode = 1;
} finally {
  await pool.end();
}
