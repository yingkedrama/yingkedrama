import { readFile, writeFile, chmod, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { randomBytes, createHash } from 'node:crypto';
import { parseEnv } from 'node:util';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ouba = process.argv[3] === '--brand' && process.argv[4] === 'ouba';
if (ouba) process.argv.splice(3, 2);
// This checkout's managed database only. Never load the local Docker environment.
const snapshotOnly = process.argv[3] === '--snapshot';
const grantsOnly = process.argv[3] === '--community-grants';
const releaseGrantsOnly = process.argv[3] === '--publication-grants';
const trialGrantsOnly = process.argv[3] === '--trial-grants';
const cpGrantsOnly = process.argv[3] === '--cp-grants';
const destination = process.argv[3] === '--destination';
const migrate = process.argv[3] === '--migrate';
if (
  process.argv.length > 4 ||
  (process.argv[3] &&
    !destination &&
    !migrate &&
    !snapshotOnly &&
    !grantsOnly &&
    !trialGrantsOnly &&
    !cpGrantsOnly &&
    !releaseGrantsOnly)
)
  throw new Error(
    'Expected no arguments, --destination, --migrate, --snapshot, --community-grants, --cp-grants, --trial-grants or --publication-grants',
  );
const folder = new URL(
  ouba
    ? '../.local/cloud/ouba/api/'
    : destination
      ? '../.local/data-migration/destination/api/'
      : '../.local/cloud/api/',
  import.meta.url,
);
const pg = createRequire(
  new URL('../packages/database/package.json', import.meta.url),
)('pg');

async function trialGrants(db) {
  await db.query(`REVOKE ALL ON app.episode_trial_clips FROM yingke_api, yingke_worker;
    GRANT SELECT ON app.episode_trial_clips TO yingke_api;
    GRANT SELECT, INSERT ON app.episode_trial_clips TO yingke_worker`);
  const { rows } = await db.query(
    `SELECT role, permission, has_table_privilege(role,'app.episode_trial_clips',permission) AS granted
     FROM unnest(ARRAY['yingke_api','yingke_worker','yingke_payments','public']) AS r(role)
     CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p(permission)`,
  );
  for (const { role, permission, granted } of rows) {
    const expected =
      (role === 'yingke_api' && permission === 'SELECT') ||
      (role === 'yingke_worker' && ['SELECT', 'INSERT'].includes(permission));
    if (granted !== expected)
      throw new Error('Trial clip privilege check failed');
  }
}

async function restrictedGrants(db, publications = releaseGrantsOnly) {
  const grants = publications
    ? {
        official_group: ['SELECT', 'UPDATE'],
        creator_backgrounds: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        creator_publications: ['SELECT', 'INSERT', 'UPDATE'],
        publication_likes: ['SELECT', 'INSERT', 'DELETE'],
        publication_comments: ['SELECT', 'INSERT', 'UPDATE'],
      }
    : {
        drama_cast: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        cast_related_dramas: ['SELECT', 'INSERT', 'DELETE'],
        cp_month_scores: ['SELECT', 'INSERT', 'UPDATE'],
        cp_votes: ['SELECT', 'INSERT'],
        cp_score_adjustments: ['SELECT', 'INSERT'],
        cp_month_results: ['SELECT', 'INSERT'],
      };
  const roles = ['yingke_api', 'yingke_worker', 'yingke_payments', 'public'];
  for (const [table, permissions] of Object.entries(grants)) {
    const name = 'app.' + pg.escapeIdentifier(table);
    await db.query(`REVOKE ALL ON ${name} FROM yingke_api`);
    await db.query(`GRANT ${permissions.join(',')} ON ${name} TO yingke_api`);
    const { rows } = await db.query(
      `SELECT role, permission, has_table_privilege(role,$1,permission) AS granted
       FROM unnest($2::text[]) AS r(role)
       CROSS JOIN unnest($3::text[]) AS p(permission)`,
      [
        name,
        roles,
        [
          'SELECT',
          'INSERT',
          'UPDATE',
          'DELETE',
          'TRUNCATE',
          'REFERENCES',
          'TRIGGER',
        ],
      ],
    );
    if (
      rows.some(
        ({ role, permission, granted }) =>
          granted !==
          (role === 'yingke_api' && permissions.includes(permission)),
      )
    )
      throw new Error('Restricted grant check failed for ' + table);
  }
}

const values = parseEnv(
  await readFile(new URL('initialization.env', folder), 'utf8'),
);
const ownerUrl = new URL(
  await readFile(new URL('migration-database', folder), 'utf8'),
);
if (
  !ownerUrl.hostname.endsWith('.neon.tech') ||
  ((destination ||
    migrate ||
    snapshotOnly ||
    grantsOnly ||
    trialGrantsOnly ||
    cpGrantsOnly ||
    releaseGrantsOnly) &&
    !ownerUrl.hostname.endsWith('.ap-southeast-1.aws.neon.tech')) ||
  ownerUrl.username !== values.MIGRATION_PGUSER ||
  ownerUrl.hostname !== values.MIGRATION_PGHOST_UNPOOLED ||
  decodeURIComponent(ownerUrl.pathname.slice(1)) !==
    values.MIGRATION_PGDATABASE ||
  ownerUrl.searchParams.get('sslmode') !== 'verify-full'
)
  throw new Error(
    'Managed migration target does not match the provisioned resource',
  );
if (ouba) {
  const target = JSON.parse(
    await readFile(new URL('neon-target.json', folder), 'utf8'),
  );
  if (
    destination ||
    target.name !== 'ouba-production-sin1' ||
    target.externalResourceId !== values.MIGRATION_NEON_PROJECT_ID ||
    !values.MIGRATION_NEON_PROJECT_ID ||
    target.host !== ownerUrl.hostname ||
    !ownerUrl.hostname.endsWith('.ap-southeast-1.aws.neon.tech') ||
    new URL(values.MIGRATION_DATABASE_URL).hostname !==
      target.host.replace('.', '-pooler.')
  )
    throw new Error('Unverified Ouba database');
}
if (migrate) {
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(
        new URL('../packages/database/scripts/migrate.mjs', import.meta.url),
      ),
    ],
    {
      env: {
        ...process.env,
        DATABASE_URL: ownerUrl.href,
        DATABASE_URL_FILE: '',
        DB_MIGRATION_TARGET: 'external',
      },
      stdio: 'inherit',
    },
  );
  if (result.error || result.status !== 0)
    throw new Error('Managed database migration did not complete');
  process.exit(0);
}
const record = new URL('database-identities.json', folder);
let identities;
if (
  snapshotOnly ||
  grantsOnly ||
  trialGrantsOnly ||
  cpGrantsOnly ||
  releaseGrantsOnly
) {
  const { snapshot, communityGrants } = await import('./cloud-community.mjs');
  const db = new pg.Client({
    connectionString: ownerUrl.href,
    connectionTimeoutMillis: 15000,
    statement_timeout: 30000,
  });
  try {
    await db.connect();
    const roles = await db.query(
      "SELECT rolname FROM pg_roles WHERE rolname IN ('yingke_api','yingke_payments','yingke_worker') AND rolcanlogin AND NOT rolsuper",
    );
    if (roles.rowCount !== 3) throw new Error('Unexpected runtime roles');
    const hashes = await db.query(
      'SELECT name,sha256 FROM app.schema_migrations ORDER BY name',
    );
    const dir = new URL('../packages/database/migrations/', import.meta.url);
    const files = (await readdir(dir))
      .filter((name) => name.endsWith('.sql'))
      .sort();
    if (!hashes.rowCount || (!snapshotOnly && hashes.rowCount !== files.length))
      throw new Error('Migration count mismatch');
    for (const [i, row] of hashes.rows.entries()) {
      if (
        row.name !== files[i] ||
        row.sha256 !==
          createHash('sha256')
            .update(await readFile(new URL(row.name, dir)))
            .digest('hex')
      )
        throw new Error('Migration mismatch');
    }
    console.log('Verified managed migration history:', hashes.rowCount);
    if (snapshotOnly) await snapshot(db, folder, pg);
    else {
      await db.query('BEGIN');
      if (trialGrantsOnly) await trialGrants(db);
      else if (cpGrantsOnly || releaseGrantsOnly) await restrictedGrants(db);
      else await communityGrants(db);
      await db.query('COMMIT');
      console.log('Verified restricted table privileges');
    }
  } catch (error) {
    console.error(
      'Managed database operation failed',
      error.code ?? error.name,
    );
    process.exitCode = 1;
  } finally {
    await db.end();
  }
  process.exit(process.exitCode ?? 0);
}
if (!values.MIGRATION_DATABASE_URL)
  throw new Error('Full provisioning requires pooled service configuration');
try {
  identities = JSON.parse(await readFile(record, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  identities = Object.fromEntries(
    ['api', 'worker', 'payments'].map((name) => [
      name,
      { role: 'yingke_' + name, password: randomBytes(24).toString('hex') },
    ]),
  );
  await writeFile(record, JSON.stringify(identities), {
    mode: 0o600,
    flag: 'wx',
  });
}
await chmod(record, 0o600);
const workerTables = [
  'transcode_jobs',
  'media_versions',
  'media_assets',
  'media_outputs',
  'media_hls',
  'media_segment_digests',
  'episodes',
  'upload_sessions',
  'outbox_events',
  'idempotency_records',
  'user_devices',
  'playback_sessions',
  'playback_events',
];
const paymentTables = [
  'purchase_orders',
  'payment_transactions',
  'entitlement_grants',
  'refunds',
  'payment_events',
  'payment_inbox',
  'store_inbox',
  'store_purchases',
  'store_revocations',
  'zpay_refund_attempts',
  'reconciliation_runs',
  'reconciliation_issues',
  'security_alerts',
  'admin_audit_logs',
];
const owner = new pg.Client({
  connectionString: ownerUrl.href,
  connectionTimeoutMillis: 7000,
  statement_timeout: 15000,
});
let transaction = false;
try {
  await owner.connect();
  const check = (
    await owner.query(
      'SELECT current_database()=$1 AS database_ok,current_user=$2 AS owner_ok',
      [values.MIGRATION_PGDATABASE, values.MIGRATION_PGUSER],
    )
  ).rows[0];
  if (!check?.database_ok || !check.owner_ok)
    throw new Error('Database identity mismatch');
  const directory = new URL(
    '../packages/database/migrations/',
    import.meta.url,
  );
  const files = (await readdir(directory))
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  const migrations = await owner.query(
    'SELECT name,sha256 FROM app.schema_migrations',
  );
  const applied = new Map(migrations.rows.map((row) => [row.name, row.sha256]));
  if (!files.length || applied.size !== files.length)
    throw new Error('Apply verified migrations before provisioning');
  for (const name of files) {
    const sql = await readFile(new URL(name, directory), 'utf8');
    if (applied.get(name) !== createHash('sha256').update(sql).digest('hex'))
      throw new Error('Migration integrity check failed');
  }
  await owner.query('BEGIN');
  transaction = true;
  for (const name of ['api', 'worker', 'payments']) {
    const identity = identities[name];
    if (
      identity.role !== 'yingke_' + name ||
      !/^[a-f0-9]{48}$/.test(identity.password)
    )
      throw new Error('Invalid role record');
    const role = pg.escapeIdentifier(identity.role);
    const existing = await owner.query(
      'SELECT rolsuper,rolcreatedb,rolcreaterole,rolreplication FROM pg_roles WHERE rolname=$1',
      [identity.role],
    );
    if (!existing.rowCount)
      await owner.query(
        `CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD ${pg.escapeLiteral(identity.password)}`,
      );
    else if (Object.values(existing.rows[0]).some(Boolean))
      throw new Error('Runtime role has elevated privileges');
    await owner.query(
      `GRANT CONNECT ON DATABASE ${pg.escapeIdentifier(values.MIGRATION_PGDATABASE)} TO ${role}`,
    );
    await owner.query(`GRANT USAGE ON SCHEMA app TO ${role}`);
    await owner.query(`ALTER ROLE ${role} SET search_path TO app,public`);
    const tables =
      name === 'worker'
        ? workerTables
        : name === 'payments'
          ? paymentTables
          : null;
    if (tables)
      await owner.query(
        `GRANT SELECT,INSERT,UPDATE,DELETE ON ${tables.map((t) => 'app.' + pg.escapeIdentifier(t)).join(',')} TO ${role}`,
      );
    else {
      await owner.query(
        `GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA app TO ${role}`,
      );
      await owner.query(`REVOKE ALL ON app.schema_migrations FROM ${role}`);
    }
    if (name === 'worker')
      await owner.query(
        `GRANT SELECT ON app.paid_media_transition_episodes,app.paid_media_transitions TO ${role}`,
      );
    if (name === 'payments') {
      await owner.query(`GRANT SELECT,INSERT ON app.product_prices TO ${role}`);
      await owner.query(
        `GRANT INSERT (event_type,aggregate_type,aggregate_id,aggregate_revision,payload) ON app.outbox_events TO ${role}`,
      );
      await owner.query(
        `GRANT UPDATE(id) ON app.users,app.commerce_products,app.store_skus TO ${role}`,
      );
      await owner.query(
        `GRANT SELECT ON app.users,app.commerce_products,app.dramas,app.episodes,app.store_config_versions,app.store_settings,app.store_skus,app.store_accounts,app.store_intents,app.zpay_accounts,app.zpay_settings,app.payment_config_versions,app.payment_channel_settings TO ${role}`,
      );
      await owner.query(
        `GRANT SELECT,DELETE ON app.identity_challenges,app.user_sessions,app.media_preview_sessions TO ${role}`,
      );
    }
  }
  const { communityGrants } = await import('./cloud-community.mjs');
  await communityGrants(owner);
  if (files.includes('0050_cp_ranking_cast.sql'))
    await restrictedGrants(owner, false);
  if (files.includes('0052_creator_publications.sql'))
    await restrictedGrants(owner, true);
  if (files.includes('0057_episode_trials.sql')) await trialGrants(owner);
  await owner.query('COMMIT');
  transaction = false;
  for (const name of ['api', 'worker', 'payments']) {
    const identity = identities[name];
    const u = new URL(
      name === 'api' ? values.MIGRATION_DATABASE_URL : ownerUrl.href,
    );
    u.username = identity.role;
    u.password = identity.password;
    u.searchParams.set('sslmode', 'verify-full');
    const client = new pg.Client({
      connectionString: u.href,
      connectionTimeoutMillis: 7000,
      statement_timeout: 7000,
    });
    try {
      await client.connect();
      const result = (
        await client.query(
          "SELECT has_schema_privilege(current_user,'app','CREATE') AS ddl, has_table_privilege(current_user,'app.schema_migrations','SELECT') AS migrations, has_table_privilege(current_user,'app.media_hls','SELECT') AS media,has_table_privilege(current_user,'app.purchase_orders','SELECT') AS commerce",
        )
      ).rows[0];
      if (
        result.ddl ||
        result.migrations ||
        (name === 'worker' && result.commerce) ||
        (name === 'payments' && result.media)
      )
        throw new Error('Runtime database privilege isolation failed');
      await client.query(
        'SELECT 1 FROM app.' +
          (name === 'worker'
            ? 'transcode_jobs'
            : name === 'payments'
              ? 'payment_inbox'
              : 'categories') +
          ' LIMIT 1',
      );
      await writeFile(new URL(name + '-database', folder), u.href, {
        mode: 0o600,
      });
      console.log('Verified restricted database role: ' + name);
    } finally {
      await client.end();
    }
  }
} catch (error) {
  if (transaction) await owner.query('ROLLBACK').catch(() => {});
  console.error(
    'Managed database provisioning failed (' +
      (error.code ?? 'validation') +
      '); credentials were not printed.',
  );
  process.exitCode = 1;
} finally {
  await owner.end();
}
