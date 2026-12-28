import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { createWriteStream, createReadStream } from 'node:fs';
import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';
import { Transform, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import assert from 'node:assert/strict';

const ouba = process.argv[4] === '--brand' && process.argv[5] === 'ouba';
if (ouba && process.argv[3] !== 'neon-provision')
  throw new Error('Unsupported brand command');
const folder = new URL(
  ouba ? '../.local/cloud/ouba/' : '../.local/data-migration/',
  import.meta.url,
);
const plan = JSON.parse(await readFile(new URL('plan.json', folder), 'utf8'));
const project = plan.destination.project;
const sourceProject = ouba ? project : plan.source.project;
if (ouba) {
  const target = JSON.parse(
    await readFile(new URL('api/neon-target.json', folder), 'utf8'),
  );
  assert.equal(target.name, 'ouba-production-sin1');
  assert.equal(target.externalResourceId, project);
  assert.equal(plan.destination.storageCell, target.host.split('.')[1]);
}
const branches = plan.destination.branches ?? {};
for (const id of [project, sourceProject]) assert.match(id, /^[a-z0-9-]+$/);
for (const id of [
  ...Object.values(branches),
  ...Object.values(ouba ? {} : plan.source.branches),
])
  assert.match(id, /^br-[a-z0-9-]+$/);
assert.match(plan.destination.storageCell, /^c-\d+$/);
const configFile = new URL('neon-auth/credentials.json', folder);
await chmod(configFile, 0o600);
const auth = JSON.parse(await readFile(configFile, 'utf8'));
assert.ok(
  auth.access_token && auth.expires_at > Date.now(),
  'CLI authentication expired',
);
export async function neonResponse(path, method = 'GET', body) {
  assert.ok(
    [project, sourceProject].some(
      (p) =>
        path === '/projects/' + p || path.startsWith('/projects/' + p + '/'),
    ),
  );
  if (method !== 'GET')
    assert.ok(
      path.startsWith('/projects/' + project + '/'),
      'Source is read only',
    );
  const response = await fetch('https://console.neon.tech/api/v2' + path, {
    method,
    headers: {
      authorization: 'Bearer ' + auth.access_token,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(path.endsWith('/download') ? 300000 : 30000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Neon migration API failed: HTTP ' + response.status);
  }
  return response;
}
export async function neon(path, method = 'GET', body) {
  const response = await neonResponse(path, method, body);
  return response.status === 204 ? {} : response.json();
}
const command = process.argv[3];
if (command === 'neon-provision') {
  const target = (await neon('/projects/' + project)).project;
  assert.equal(target.region_id, 'aws-ap-southeast-1');
  assert.equal(target.org_id, plan.destination.organization);
  if (ouba) {
    assert.equal(target.name, 'ouba-production-sin1');
    const path = '/projects/' + project + '/branches';
    for (const key of ['uploads', 'media']) {
      const name = 'ouba-' + key;
      const list = (await neon(path)).branches;
      const main = list.find((b) => b.default);
      assert.ok(main);
      const branch =
        list.find((b) => b.name === name) ??
        (
          await neon(path, 'POST', {
            branch: { name, parent_id: main.id, schema_only: true },
          })
        ).branch;
      assert.equal(branch.parent_id, main.id);
      assert.equal(branch.project_id, project);
      branches[key] = branch.id;
      console.log('Checked storage branch:', name);
      const bucketsPath = path + '/' + branch.id + '/buckets';
      for (const bucket of key === 'uploads'
        ? ['ouba-originals', 'ouba-media']
        : ['ouba-media']) {
        const get = async () =>
          (await neon(bucketsPath)).buckets.find((b) => b.name === bucket);
        if (!(await get()))
          await neon(bucketsPath, 'POST', {
            name: bucket,
            access_level: 'private',
          });
        assert.equal((await get()).access_level, 'private');
        console.log('Checked private bucket:', bucket);
      }
    }
    assert.notEqual(branches.uploads, branches.media);
    plan.destination.branches = branches;
    await writeFile(new URL('plan.json', folder), JSON.stringify(plan), {
      mode: 0o600,
    });
  }
  const roles = [
    [
      'api-upload-writer-sin1',
      'uploads',
      ['storage:read', 'storage:write'],
      'api/upload-writer.env',
    ],
    [
      'worker-upload-reader-sin1',
      'uploads',
      ['storage:read'],
      'media-worker/upload-reader.env',
    ],
    [
      'api-media-reader-sin1',
      'media',
      ['storage:read'],
      'api/media-reader.env',
    ],
    [
      'worker-media-writer-sin1',
      'media',
      ['storage:read', 'storage:write'],
      'media-worker/media-writer.env',
    ],
  ];
  const report = [];
  for (const [name, branchName, scopes, file] of roles) {
    const branch = branches[branchName];
    const path =
      '/projects/' + project + '/branches/' + branch + '/credentials';
    const credentials = (await neon(path)).credentials;
    let meta = credentials.find((c) => c.name === name && !c.revoked_at);
    let secret;
    if (meta)
      secret = await neon(
        path + '/' + encodeURIComponent(meta.token_id) + '/reveal',
        'POST',
      );
    else {
      secret = await neon(path, 'POST', {
        name,
        scopes,
        principal_type: 'user',
        expires_at: new Date(Date.now() + 90 * 86400000).toISOString(),
      });
      meta = secret;
    }
    assert.equal(meta.branch_id, branch);
    const granted = meta.scopes.map((s) =>
      typeof s === 'string' ? s : s.scope,
    );
    assert.deepEqual(granted.sort(), [...scopes].sort());
    assert.ok(
      meta.expires_at &&
        Date.parse(meta.expires_at) <= Date.now() + 90 * 86400000 + 60000,
    );
    assert.ok(secret.token_id && secret.s3_secret_access_key);
    const values = {
      AWS_ACCESS_KEY_ID: secret.token_id,
      AWS_SECRET_ACCESS_KEY: secret.s3_secret_access_key,
      AWS_ENDPOINT_URL_S3:
        'https://' +
        branch +
        '.storage.' +
        plan.destination.storageCell +
        '.ap-southeast-1.aws.neon.tech',
      AWS_REGION: 'ap-southeast-1',
    };
    const destination = new URL((ouba ? '' : 'destination/') + file, folder);
    await mkdir(new URL('./', destination), { recursive: true, mode: 0o700 });
    await writeFile(
      destination,
      Object.entries(values)
        .map(([k, v]) => k + '=' + v)
        .join('\n') + '\n',
      { mode: 0o600 },
    );
    report.push({
      name,
      scopes,
      branch,
      expiresAt: meta.expires_at,
      savedPrivately: true,
    });
  }
  await writeFile(
    new URL(
      ouba ? 'storage-layout.json' : 'destination/storage-layout.json',
      folder,
    ),
    JSON.stringify({
      uploadBranch: branches.uploads,
      mediaBranch: branches.media,
      adminOrigin: ouba
        ? 'https://admin.oouba.tv'
        : 'https://admin.hulaquan.tv',
      creatorOrigin: ouba ? 'https://creator.oouba.tv' : 'https://hulaquan.tv',
    }),
    { mode: 0o600 },
  );
  await writeFile(
    new URL('storage-identities.json', folder),
    JSON.stringify(report, null, 2),
    { mode: 0o600 },
  );
  console.log(
    JSON.stringify({ project, region: 'ap-southeast-1', identities: report }),
  );
} else if (command === 'neon-inventory') {
  for (const id of [sourceProject, project]) {
    const p = (await neon('/projects/' + id)).project;
    console.log({
      project: id,
      region: p.region_id,
      plan:
        p.org_id === plan.destination.organization
          ? 'existing Vercel Free installation'
          : 'unverified',
    });
  }
  const path =
    '/projects/' +
    sourceProject +
    '/branches/' +
    plan.source.branches.uploads +
    '/buckets';
  const buckets = await neon(path);
  await writeFile(
    new URL('source-buckets.json', folder),
    JSON.stringify(buckets),
    { mode: 0o600 },
  );
  console.log({ bucketsFields: Object.keys(buckets) });
} else if (
  ['neon-object-inventory', 'neon-verify-final-objects'].includes(command)
) {
  const inventory = [];
  for (const [name, branch] of Object.entries(plan.source.branches)) {
    const path =
      '/projects/' + sourceProject + '/branches/' + branch + '/buckets';
    const { buckets } = await neon(path);
    for (const bucket of buckets) {
      assert.equal(bucket.access_level, 'private');
      let cursor;
      do {
        const q = new URLSearchParams({ limit: '500', delimiter: '' });
        if (cursor) q.set('cursor', cursor);
        const page = await neon(
          path + '/' + encodeURIComponent(bucket.name) + '/objects?' + q,
        );
        assert.equal(
          page.folders?.length ?? 0,
          0,
          'Object listing unexpectedly collapsed folders',
        );
        for (const object of page.objects)
          inventory.push({
            branchName: name,
            branch,
            bucket: bucket.name,
            ...object,
          });
        assert.ok(!page.is_truncated || page.next_cursor);
        cursor = page.is_truncated ? page.next_cursor : undefined;
      } while (cursor);
    }
  }
  if (command === 'neon-verify-final-objects') {
    const freeze = JSON.parse(
      await readFile(new URL('source-freeze.json', folder), 'utf8'),
    );
    assert.equal(freeze.frozen, true);
    const backedUp = JSON.parse(
      await readFile(new URL('object-backup.json', folder), 'utf8'),
    );
    const canonical = (rows) =>
      rows
        .map((x) =>
          JSON.stringify([x.branchName, x.bucket, x.key, x.size, x.etag]),
        )
        .sort();
    assert.ok(
      JSON.stringify(canonical(inventory)) ===
        JSON.stringify(canonical(backedUp)),
      'Source objects changed; copy and verify the changed objects before cutover',
    );
    const copied = JSON.parse(
      await readFile(new URL('copy-verification.json', folder), 'utf8'),
    );
    const expected = createHash('sha256')
      .update(
        JSON.stringify(
          backedUp.map((x) => [
            x.branchName,
            x.bucket,
            x.key,
            x.size,
            x.sha256,
          ]),
        ),
      )
      .digest('hex');
    assert.equal(copied.complete?.sha256, expected);
    await writeFile(
      new URL('source-objects-final.json', folder),
      JSON.stringify({
        checkedAt: new Date().toISOString(),
        sourceFreezeAt: freeze.at,
        objects: inventory.length,
        copiedDigestMatched: true,
      }),
      { mode: 0o600 },
    );
  }
  await writeFile(
    new URL('source-object-manifest.json', folder),
    JSON.stringify(inventory, null, 2),
    { mode: 0o600 },
  );
  console.log({
    count: inventory.length,
    bytes: inventory.reduce(
      (sum, x) => sum + Number(x.size ?? x.size_bytes ?? 0),
      0,
    ),
    fields: Object.keys(inventory[0] ?? {}),
  });
} else if (command === 'neon-object-backup') {
  const objects = JSON.parse(
    await readFile(new URL('source-object-manifest.json', folder), 'utf8'),
  );
  assert.ok(
    objects.reduce((n, o) => n + Number(o.size), 0) <= 500 * 1024 * 1024,
    'Object backup exceeds free migration budget',
  );
  const backupFolder = new URL('objects/', folder);
  await mkdir(backupFolder, { mode: 0o700, recursive: true });
  const keyFile = new URL('objects.key', folder);
  let key;
  try {
    key = await readFile(keyFile);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    key = randomBytes(32);
    await writeFile(keyFile, key, { mode: 0o600, flag: 'wx' });
  }
  const recordFile = new URL('object-backup.json', folder);
  let records = await readFile(recordFile, 'utf8')
    .then(JSON.parse)
    .catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
  for (const object of objects) {
    const id = createHash('sha256')
      .update(JSON.stringify([object.branch, object.bucket, object.key]))
      .digest('hex');
    const existing = records.find(
      (r) => r.id === id && r.etag === object.etag && r.size === object.size,
    );
    if (existing) {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(existing.iv, 'hex'),
      );
      decipher.setAuthTag(Buffer.from(existing.tag, 'hex'));
      const hash = createHash('sha256');
      await pipeline(
        createReadStream(new URL(id + '.enc', backupFolder)),
        decipher,
        new Transform({
          transform(chunk, _, cb) {
            hash.update(chunk);
            cb();
          },
        }),
      );
      assert.equal(hash.digest('hex'), existing.sha256);
      continue;
    }
    const response = await neonResponse(
      '/projects/' +
        sourceProject +
        '/branches/' +
        object.branch +
        '/buckets/' +
        encodeURIComponent(object.bucket) +
        '/objects/' +
        encodeURIComponent(object.key) +
        '/download',
    );
    assert.ok(response.body);
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv),
      hash = createHash('sha256');
    let size = 0;
    await pipeline(
      Readable.fromWeb(response.body),
      new Transform({
        transform(chunk, _, cb) {
          size += chunk.length;
          if (size > object.size)
            return cb(new Error('Object grew during backup'));
          hash.update(chunk);
          cb(null, chunk);
        },
      }),
      cipher,
      createWriteStream(new URL(id + '.enc', backupFolder), { mode: 0o600 }),
    );
    assert.equal(size, object.size);
    const record = {
      ...object,
      id,
      sha256: hash.digest('hex'),
      iv: iv.toString('hex'),
      tag: cipher.getAuthTag().toString('hex'),
    };
    records = records.filter((r) => r.id !== id);
    records.push(record);
    await writeFile(recordFile, JSON.stringify(records), { mode: 0o600 });
    console.log({
      backedUp: records.length,
      total: objects.length,
      bytes: records.reduce((n, r) => n + r.size, 0),
    });
  }
  key.fill(0);
  console.log({
    objectBackupComplete: true,
    objects: records.length,
    bytes: records.reduce((n, r) => n + r.size, 0),
    encrypted: true,
  });
} else throw new Error('Unknown Neon migration command');
