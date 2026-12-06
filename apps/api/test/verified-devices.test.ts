import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  Boolean as AsnBoolean,
  Constructed,
  Enumerated,
  Integer,
  OctetString,
  Sequence,
  Set,
} from 'asn1js';
import { encode } from 'cbor2';
import { pool, query, transaction } from '@shortvideo/database';
import { closeRuntime, connectRuntime } from '@shortvideo/runtime';
import {
  deviceDigest,
  iosAssertionPolicy,
  verifyDeviceAttestation,
} from '../src/security/device-attestation';
import { identityService } from '../src/services/identity';
import type { Identity } from '../src/services/identity';
import {
  enrollDevice,
  issueDeviceChallenge,
  listVerifiedDevices,
  removeVerifiedDevice,
} from '../src/services/verified-devices';

test('Android certificate proof and concurrent account device enrollment', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'hulahoop-attestation-'));
  const openssl = (...args: string[]) =>
    execFileSync('openssl', args, { cwd: directory, stdio: 'ignore' });
  const userId = randomUUID();
  const issuer = 'root.pem';
  const packageName = 'com.example.hulahoop.fixture';
  const certificate = randomBytes(32);
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'https://android.googleapis.com/attestation/status');
    return Response.json(
      { entries: {} },
      { headers: { 'cache-control': 'max-age=60' } },
    );
  });
  t.after(async () => {
    await query('DELETE FROM identity_challenges WHERE actor_id=$1', [userId]);
    await query('DELETE FROM user_sessions WHERE user_id=$1', [userId]);
    await query('DELETE FROM verified_devices WHERE user_id=$1', [userId]);
    await query('DELETE FROM users WHERE id=$1', [userId]);
    await closeRuntime();
    await pool.end();
    rmSync(directory, { recursive: true, force: true });
  });
  openssl(
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:P-256',
    '-pkeyopt',
    'ec_param_enc:named_curve',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=Local test attestation root',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-addext',
    'keyUsage=critical,keyCertSign,cRLSign',
    '-keyout',
    'root.key',
    '-out',
    issuer,
  );
  const root = readFileSync(join(directory, issuer));
  process.env.DEVICE_ANDROID_TRUST_ROOTS = root.toString();
  process.env.APP_ANDROID_PACKAGE_NAME = packageName;
  process.env.APP_ANDROID_CERT_SHA256 = certificate.toString('hex');
  process.env.DEVICE_ANDROID_MIN_VERSION = '120';

  function proof(challenge: string, version = 120, locked = true) {
    const label = randomUUID();
    const bytes = (value: Uint8Array) =>
      new OctetString({ valueHex: Uint8Array.from(value).buffer });
    const constructed = (tagNumber: number, value: Sequence | OctetString) =>
      new Constructed({ idBlock: { tagClass: 3, tagNumber }, value: [value] });
    const application = new Sequence({
      value: [
        new Set({
          value: [
            new Sequence({
              value: [
                bytes(Buffer.from(packageName)),
                new Integer({ value: version }),
              ],
            }),
          ],
        }),
        new Set({ value: [bytes(certificate)] }),
      ],
    });
    const attestation = new Sequence({
      value: [
        new Integer({ value: 300 }),
        new Enumerated({ value: 1 }),
        new Integer({ value: 300 }),
        new Enumerated({ value: 1 }),
        bytes(deviceDigest(challenge)),
        bytes(Buffer.alloc(0)),
        new Sequence({
          value: [
            constructed(709, bytes(new Uint8Array(application.toBER(false)))),
          ],
        }),
        new Sequence({
          value: [
            constructed(
              704,
              new Sequence({
                value: [
                  bytes(Buffer.alloc(32)),
                  new AsnBoolean({ value: locked }),
                  new Enumerated({ value: 0 }),
                  bytes(Buffer.alloc(32)),
                ],
              }),
            ),
          ],
        }),
      ],
    });
    writeFileSync(
      join(directory, label + '.ext'),
      [
        'basicConstraints=critical,CA:FALSE',
        'keyUsage=digitalSignature',
        '1.3.6.1.4.1.11129.2.1.17=DER:' +
          Buffer.from(attestation.toBER(false)).toString('hex'),
      ].join('\n'),
    );
    openssl(
      'req',
      '-new',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-pkeyopt',
      'ec_param_enc:named_curve',
      '-nodes',
      '-subj',
      '/CN=Local attestation fixture',
      '-keyout',
      label + '.key',
      '-out',
      label + '.csr',
    );
    openssl(
      'x509',
      '-req',
      '-in',
      label + '.csr',
      '-CA',
      issuer,
      '-CAkey',
      'root.key',
      '-CAcreateserial',
      '-days',
      '1',
      '-extfile',
      label + '.ext',
      '-out',
      label + '.pem',
    );
    const leaf = readFileSync(join(directory, label + '.pem'));
    return {
      platform: 'android' as const,
      chain: [leaf, root].map((value) =>
        new X509Certificate(value).raw.toString('base64'),
      ),
    };
  }
  await connectRuntime();
  await query(
    "INSERT INTO users(id,account_kind,display_name) VALUES($1,'registered','Attestation fixture')",
    [userId],
  );
  const sessions = await Promise.all(
    Array.from({ length: 3 }, async (): Promise<Identity> => {
      const sessionId = randomUUID();
      await query(
        `INSERT INTO user_sessions(id,user_id,access_hash,refresh_hash,label,access_expires_at,expires_at)
      VALUES($1,$2,$3,$4,'fixture',now()+interval '15 minutes',now()+interval '1 hour')`,
        [
          sessionId,
          userId,
          randomBytes(32).toString('hex'),
          randomBytes(32).toString('hex'),
        ],
      );
      return { userId, sessionId, registered: true };
    }),
  );
  const [owner] = sessions;
  assert.ok(owner);
  const firstContact = 'device-' + userId + '@example.test';
  await query(
    `INSERT INTO user_identities(user_id,kind,identifier,verified_at)
     VALUES($1,'email',$2,now()),($1,'phone','+12025550196',now()-interval '1 day')`,
    [userId, firstContact],
  );
  let code = '';
  const identities = identityService({
    async send(_kind, identifier, value) {
      assert.equal(identifier, firstContact);
      code = value;
    },
  });
  await assert.rejects(
    identities.challenge(
      {
        kind: 'email',
        identifier: 'other-' + firstContact,
        purpose: 'replace_device',
      },
      userId,
      owner,
    ),
    { code: 'INVALID_IDENTITY' },
  );
  const contactProof = await identities.challenge(
    { kind: 'email', identifier: firstContact, purpose: 'replace_device' },
    userId,
    owner,
  );
  const invalid = code === '123456' ? '654321' : '123456';
  await assert.rejects(
    identities.verifyDeviceReplacement(owner, {
      challengeId: contactProof.challengeId,
      code: invalid,
    }),
    { code: 'INVALID_CODE' },
  );
  await identities.verifyDeviceReplacement(owner, {
    challengeId: contactProof.challengeId,
    code,
  });
  await assert.rejects(
    identities.verifyDeviceReplacement(owner, {
      challengeId: contactProof.challengeId,
      code,
    }),
    { code: 'INVALID_CODE' },
  );

  const verification = { challengeId: randomUUID(), code: '123456' };
  const inputs = await Promise.all(
    sessions.map(async (device) => {
      const { challenge } = await issueDeviceChallenge(
        'enroll',
        device.sessionId ?? undefined,
      );
      return { challenge, attestation: proof(challenge), verification };
    }),
  );
  const results = await Promise.allSettled(
    sessions.map(async (device, index) => {
      const input = inputs[index];
      assert.ok(input);
      return enrollDevice(device, input, async () => {});
    }),
  );
  const failedIndex = results.findIndex(
    (result) => result.status === 'rejected',
  );
  const rejected = results[failedIndex];
  assert.ok(rejected?.status === 'rejected');
  assert.equal(rejected.reason.code, 'DEVICE_SLOTS_FULL');
  assert.equal(
    results.filter((result) => result.status === 'fulfilled').length,
    2,
  );
  const active = await query<{ id: string }>(
    'SELECT id FROM verified_devices WHERE user_id=$1 ORDER BY slot',
    [userId],
  );
  const [removed, kept] = active;
  const third = sessions[failedIndex];
  const staleInput = inputs[failedIndex];
  assert.ok(removed && kept && third && staleInput);
  await assert.rejects(
    enrollDevice(third, staleInput, async () => {}),
    { code: 'DEVICE_CHALLENGE_INVALID' },
  );
  const { challenge } = await issueDeviceChallenge(
    'enroll',
    third.sessionId ?? undefined,
  );
  await assert.rejects(
    verifyDeviceAttestation(proof(challenge, 119), challenge),
    { code: 'DEVICE_UNTRUSTED' },
  );
  await assert.rejects(
    verifyDeviceAttestation(proof(challenge, 120, false), challenge),
    { code: 'DEVICE_UNTRUSTED' },
  );
  await assert.rejects(
    verifyDeviceAttestation(proof(challenge), '0'.repeat(64)),
    { code: 'DEVICE_UNTRUSTED' },
  );
  const replacement = await enrollDevice(
    third,
    {
      challenge,
      attestation: proof(challenge),
      replaceDeviceId: removed.id,
      verification,
    },
    async () => {},
  );
  assert.notEqual(replacement.deviceId, removed.id);
  assert.equal((await listVerifiedDevices(userId)).length, 2);
  await assert.rejects(
    transaction((db) => removeVerifiedDevice(db, userId, kept.id)),
    { code: 'DEVICE_REPLACEMENT_LIMIT' },
  );
});

test('iOS assertion policy requires signed device metadata for approved builds and distribution', () => {
  process.env.DEVICE_IOS_TEAM_ID = 'TESTTEAM00';
  process.env.DEVICE_IOS_BUNDLE_ID = 'com.example.hulahoop.fixture';
  process.env.DEVICE_IOS_ALLOWED_BUILDS = '120';
  delete process.env.DEVICE_IOS_ALLOW_TESTFLIGHT;
  const fixture = (version: string, category: number) =>
    Buffer.from(
      encode({
        authenticatorData: Uint8Array.from(
          Buffer.concat([
            Buffer.alloc(37),
            Buffer.from(
              encode({
                apple_bundle_version_01: version,
                apple_validation_category_01: Uint8Array.from([
                  category,
                  0,
                  0,
                  0,
                ]),
              }),
            ),
          ]),
        ),
      }),
    );
  assert.equal(
    iosAssertionPolicy(fixture('120', 4)).bundleIdentifier,
    process.env.DEVICE_IOS_BUNDLE_ID,
  );
  assert.throws(() => iosAssertionPolicy(fixture('119', 4)));
  assert.throws(() => iosAssertionPolicy(fixture('120', 2)));
  assert.throws(() =>
    iosAssertionPolicy(
      Buffer.from(encode({ authenticatorData: new Uint8Array(37) })),
    ),
  );
  process.env.DEVICE_IOS_ALLOW_TESTFLIGHT = 'true';
  assert.doesNotThrow(() => iosAssertionPolicy(fixture('120', 2)));
});
