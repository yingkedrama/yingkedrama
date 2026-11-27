import { createHash } from 'node:crypto';
import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { ApiError } from '../errors';
export async function idempotent<T>(
  db: Db,
  actor: string,
  scope: string,
  key: string,
  body: unknown,
  work: () => Promise<T>,
): Promise<T> {
  const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    actor + ':' + scope + ':' + key,
  ]);
  const [old] = await query<{ request_hash: string; result: T }>(
    'SELECT request_hash,result FROM idempotency_records WHERE actor=$1 AND scope=$2 AND key=$3',
    [actor, scope, key],
    db,
  );
  if (old) {
    if (old.request_hash !== hash)
      throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', '重复请求的内容不一致');
    return old.result;
  }
  const result = await work();
  await db.query(
    'INSERT INTO idempotency_records(actor,scope,key,request_hash,result) VALUES($1,$2,$3,$4,$5)',
    [actor, scope, key, hash, JSON.stringify(result)],
  );
  return result;
}
