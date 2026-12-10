import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
export function provisionSecurity({
  root,
  project,
  config,
  directory,
  configFile,
}) {
  const folder = join(root, '.local/service-secrets');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // Existing secret files are read-only for runtime mounts; make only our generated files writable while refreshing them.
  for (const name of [
    'api-database',
    'worker-database',
    'payments-database',
    'api-redis',
    'worker-redis',
    'api-s3',
    'worker-s3',
    'admin-password',
    'session',
    'reader-s3',
    'media-keyring',
    'gateway-secret',
    'payment-config-key',
  ]) {
    const path = join(folder, name);
    if (existsSync(path)) chmodSync(path, 0o600);
  }
  const record = join(folder, 'identities.json');
  const roles = existsSync(record)
    ? JSON.parse(readFileSync(record, 'utf8'))
    : Object.fromEntries(
        ['api', 'worker', 'payments', 'reader'].map((name) => [
          name,
          {
            db: 'sv_' + name + '_' + project.slice(-10),
            password: randomBytes(24).toString('hex'),
            s3: 'sv' + name + project.slice(-10),
            s3secret: randomBytes(24).toString('hex'),
          },
        ]),
      );
  if (!existsSync(record))
    writeFileSync(record, JSON.stringify(roles), { mode: 0o600, flag: 'wx' });
  const compose = [
    'compose',
    '--project-name',
    project,
    '--project-directory',
    directory,
    '--env-file',
    configFile,
    '-f',
    join(directory, 'compose.yaml'),
  ];
  function run(args, input) {
    const r = spawnSync('docker', [...compose, ...args], {
      cwd: root,
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...config },
    });
    if (r.status !== 0)
      throw new Error(
        'Security provisioning failed; no credential output was printed',
      );
  }
  const worker = [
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
  const payments = [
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
  let sql = 'BEGIN;\n';
  for (const name of ['api', 'worker', 'payments']) {
    const role = roles[name];
    if (!/^[a-z0-9_]+$/.test(role.db) || !/^[a-f0-9]{48}$/.test(role.password))
      throw new Error('Invalid local role configuration');
    sql += `SELECT 'CREATE ROLE ${role.db} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD ''${role.password}''' WHERE NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='${role.db}') \\gexec\n`;
    sql += `GRANT CONNECT ON DATABASE ${config.POSTGRES_DB} TO ${role.db}; GRANT USAGE ON SCHEMA app TO ${role.db}; ALTER ROLE ${role.db} SET search_path TO app,public;\n`;
    const tables =
      name === 'api' ? null : name === 'worker' ? worker : payments;
    sql += tables
      ? `GRANT SELECT,INSERT,UPDATE,DELETE ON ${tables.map((t) => 'app.' + t).join(',')} TO ${role.db};\n`
      : `GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA app TO ${role.db}; REVOKE ALL ON app.schema_migrations FROM ${role.db};\n`;
    if (name === 'worker')
      sql += `GRANT SELECT ON app.paid_media_transition_episodes,app.paid_media_transitions TO ${role.db};\n`;
    if (name === 'payments')
      sql += `GRANT INSERT (event_type,aggregate_type,aggregate_id,aggregate_revision,payload) ON app.outbox_events TO ${role.db};\n`;
    if (name === 'payments')
      sql += `GRANT SELECT ON app.users,app.commerce_products,app.dramas,app.episodes,app.store_config_versions,app.store_settings,app.store_skus,app.store_accounts,app.store_intents,app.zpay_accounts,app.zpay_settings,app.payment_config_versions,app.payment_channel_settings TO ${role.db};GRANT SELECT,INSERT ON app.product_prices TO ${role.db};GRANT UPDATE(id) ON app.users TO ${role.db};GRANT UPDATE(id) ON app.commerce_products,app.store_skus TO ${role.db};GRANT SELECT,DELETE ON app.identity_challenges,app.user_sessions,app.media_preview_sessions TO ${role.db};\n`;
  }
  sql += 'COMMIT;';
  run(
    [
      'exec',
      '-T',
      'postgres',
      'psql',
      '--no-psqlrc',
      '--set=ON_ERROR_STOP=1',
      '--username',
      config.POSTGRES_USER,
      '--dbname',
      config.POSTGRES_DB,
    ],
    sql,
  );
  const policies = {
    api: [
      {
        Effect: 'Allow',
        Action: [
          's3:GetObject',
          's3:PutObject',
          's3:AbortMultipartUpload',
          's3:ListMultipartUploadParts',
          's3:DeleteObject',
        ],
        Resource: ['arn:aws:s3:::originals/*', 'arn:aws:s3:::media/assets/*'],
      },
    ],
    worker: [
      {
        Effect: 'Allow',
        Action: [
          's3:GetObject',
          's3:AbortMultipartUpload',
          's3:ListMultipartUploadParts',
        ],
        Resource: ['arn:aws:s3:::originals/*'],
      },
      {
        Effect: 'Allow',
        Action: ['s3:GetObject', 's3:PutObject'],
        Resource: ['arn:aws:s3:::media/videos/*'],
      },
    ],
    reader: [
      {
        Effect: 'Allow',
        Action: ['s3:GetObject'],
        Resource: ['arn:aws:s3:::media/videos/*'],
      },
    ],
  };
  let script =
    'set -eu\nmc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null\n';
  for (const [name, statements] of Object.entries(policies)) {
    const role = roles[name];
    script += `printf '%s' '${JSON.stringify({ Version: '2012-10-17', Statement: statements })}' >/tmp/${name}.json\nmc admin user add local '${role.s3}' '${role.s3secret}' >/dev/null\nmc admin policy create local sv-${name} /tmp/${name}.json >/dev/null\nmc admin policy attach local sv-${name} --user '${role.s3}' >/dev/null\n`;
  }
  run(
    [
      'run',
      '--rm',
      '--no-deps',
      '-T',
      '--entrypoint',
      '/bin/sh',
      'minio-init',
      '-s',
    ],
    script,
  );
  process.loadEnvFile(join(root, '.env.local'));
  const settings = join(root, '.local/service-env');
  mkdirSync(settings, { recursive: true, mode: 0o700 });
  for (const name of ['api', 'worker', 'payments', 'admin', 'gateway']) {
    const values = {
      NODE_ENV: 'production',
      SERVICE_ROLE: name,
      API_HOST: '0.0.0.0',
      API_PORT: '4017',
      API_INTERNAL_URL: 'http://api:4017',
      MEDIA_PUBLIC_BASE_URL: 'https://media.example.invalid',
      ADMIN_ORIGIN: config.ADMIN_ORIGIN,
      CREATOR_WEB_ORIGIN: config.CREATOR_WEB_ORIGIN ?? 'http://localhost:3001',
      TRUSTED_PROXY_CIDRS: '172.16.0.0/12',
    };
    if (['api', 'worker', 'payments'].includes(name)) {
      const role = roles[name];
      const url = new URL('postgresql://postgres:5432/' + config.POSTGRES_DB);
      url.username = role.db;
      url.password = role.password;
      writeFileSync(join(folder, name + '-database'), url.href, {
        mode: 0o600,
      });
      values.DATABASE_URL_FILE = '/run/secrets/database';
    }
    if (['api', 'worker'].includes(name)) {
      const role = roles[name];
      for (const key of [
        'CACHE_NAMESPACE',
        'BULLMQ_PREFIX',
        'S3_REGION',
        'S3_BUCKET_ORIGINALS',
        'S3_BUCKET_MEDIA',
        'S3_FORCE_PATH_STYLE',
      ])
        values[key] = process.env[key];
      const redis = new URL(process.env.REDIS_URL);
      redis.hostname = 'redis';
      redis.port = '6379';
      writeFileSync(join(folder, name + '-redis'), redis.href, { mode: 0o600 });
      values.REDIS_URL_FILE = '/run/secrets/redis';
      values.S3_ENDPOINT = 'http://minio:9000';
      values.S3_PUBLIC_ENDPOINT = process.env.S3_PUBLIC_ENDPOINT;
      values.S3_ACCESS_KEY_ID = role.s3;
      writeFileSync(join(folder, name + '-s3'), role.s3secret, { mode: 0o600 });
      values.S3_SECRET_ACCESS_KEY_FILE = '/run/secrets/s3';
      values.MEDIA_KEYRING_FILE = '/run/secrets/media-keyring';
    }
    if (name === 'admin')
      values.ADMIN_UPLOAD_ORIGINS = process.env.S3_PUBLIC_ENDPOINT;
    if (name === 'api') {
      values.ADMIN_USERNAME = config.ADMIN_USERNAME;
      values.APP_ANDROID_PACKAGE_NAME = process.env.APP_ANDROID_PACKAGE_NAME;
      values.APP_ANDROID_CERT_SHA256 = process.env.APP_ANDROID_CERT_SHA256;
      // API-only environment file is mode 0600; never pass push credentials to clients/workers.
      values.GETUI_APP_ID = process.env.GETUI_APP_ID;
      values.GETUI_APP_KEY = process.env.GETUI_APP_KEY;
      values.GETUI_MASTER_SECRET = process.env.GETUI_MASTER_SECRET;
      for (const [key, value] of [
        ['admin-password', config.ADMIN_PASSWORD],
        ['session', process.env.SESSION_SECRET],
        ['reader-s3', roles.reader.s3secret],
      ])
        writeFileSync(join(folder, key), value, { mode: 0o600 });
      values.ADMIN_PASSWORD_FILE = '/run/secrets/admin-password';
      values.SESSION_SECRET_FILE = '/run/secrets/session';
      values.S3_MEDIA_ACCESS_KEY_ID = roles.reader.s3;
      values.S3_MEDIA_SECRET_KEY_FILE = '/run/secrets/reader-s3';
    }
    if (['api', 'payments'].includes(name))
      values.PAYMENT_CONFIG_ENCRYPTION_KEY_FILE =
        '/run/secrets/payment-config-key';
    if (['api', 'admin', 'gateway'].includes(name))
      values.GATEWAY_AUTH_SECRET_FILE = '/run/secrets/gateway-secret';
    writeFileSync(
      join(settings, name + '.env'),
      Object.entries(values)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => k + '=' + v)
        .join('\n') + '\n',
      { mode: 0o600 },
    );
  }
  writeFileSync(
    join(folder, 'media-keyring'),
    readFileSync(process.env.MEDIA_KEYRING_FILE),
    { mode: 0o444 },
  );
  writeFileSync(
    join(folder, 'payment-config-key'),
    readFileSync(process.env.PAYMENT_CONFIG_ENCRYPTION_KEY_FILE),
    { mode: 0o600 },
  );
  writeFileSync(
    join(folder, 'gateway-secret'),
    readFileSync(process.env.GATEWAY_AUTH_SECRET_FILE),
    { mode: 0o444 },
  );
  for (const file of [
    'api-database',
    'worker-database',
    'payments-database',
    'api-redis',
    'worker-redis',
    'api-s3',
    'worker-s3',
    'admin-password',
    'session',
    'reader-s3',
    'media-keyring',
    'gateway-secret',
    'payment-config-key',
  ])
    chmodSync(join(folder, file), 0o444);
  console.log(
    'Created separate database and S3 runtime identities. Migration ownership was preserved.',
  );
}
