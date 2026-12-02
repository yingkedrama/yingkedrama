import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type {
  VerificationChannel,
  VerificationProvider,
} from '@shortvideo/contracts';

const columns =
  'channel,provider,fields,encrypted_secret,enabled,row_version::text AS "rowVersion"';

export type VerificationChannelRecord = {
  channel: VerificationChannel;
  provider: VerificationProvider;
  fields: Record<string, string>;
  encrypted_secret: unknown;
  enabled: boolean;
  rowVersion: string;
};

export function listVerificationChannels() {
  return query<VerificationChannelRecord>(
    'SELECT ' + columns + ' FROM verification_channels ORDER BY channel',
  );
}

export async function findVerificationChannel(
  channel: VerificationChannel,
  db?: Db,
) {
  const [row] = await query<VerificationChannelRecord>(
    'SELECT ' + columns + ' FROM verification_channels WHERE channel=$1',
    [channel],
    db,
  );
  return row;
}

export async function writeVerificationChannel(
  db: Db,
  record: VerificationChannelRecord,
) {
  const result = await db.query(
    `INSERT INTO verification_channels(channel,provider,fields,encrypted_secret,enabled)
      VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(channel) DO UPDATE SET provider=excluded.provider,fields=excluded.fields,
        encrypted_secret=excluded.encrypted_secret,enabled=excluded.enabled,
        row_version=verification_channels.row_version+1,updated_at=now()
      WHERE verification_channels.row_version=$6`,
    [
      record.channel,
      record.provider,
      record.fields,
      record.encrypted_secret,
      record.enabled,
      record.rowVersion,
    ],
  );
  return result.rowCount === 1;
}
