import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, sign, X509Certificate } from 'node:crypto';
const n = (value: number, bytes = 4) => {
  const b = Buffer.alloc(bytes);
  bytes === 2 ? b.writeUInt16LE(value) : b.writeUInt32LE(value);
  return b;
};
const field = (b: Buffer) => Buffer.concat([n(b.length), b]);
const sequence = (...b: Buffer[]) => field(Buffer.concat(b.map(field)));
export function signedApk(version = 102, unsupportedScheme = false) {
  const folder = mkdtempSync(join(tmpdir(), 'yingke-apk-test-'));
  try {
    const key = join(folder, 'private'),
      cert = join(folder, 'certificate');
    const r = spawnSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        key,
        '-out',
        cert,
        '-subj',
        '/CN=Local APK test only',
        '-days',
        '1',
      ],
      { stdio: 'ignore' },
    );
    if (r.status !== 0)
      throw new Error('openssl test fixture generation failed');
    const x509 = new X509Certificate(readFileSync(cert)),
      privateKey = readFileSync(key);
    const strings = [
      'manifest',
      'package',
      'com.yingke.drama',
      'versionCode',
      'versionName',
      '0.1.2',
      'http://schemas.android.com/apk/res/android',
      'uses-sdk',
      'minSdkVersion',
    ];
    const encoded = strings.map((s) =>
      Buffer.concat([n(s.length, 2), Buffer.from(s, 'utf16le'), n(0, 2)]),
    );
    let offset = 0;
    const pool = Buffer.concat([
      n(1, 2),
      n(28, 2),
      n(28 + strings.length * 4 + encoded.reduce((a, b) => a + b.length, 0)),
      n(strings.length),
      n(0),
      n(0),
      n(28 + strings.length * 4),
      n(0),
      ...encoded.map((b) => {
        const at = offset;
        offset += b.length;
        return n(at);
      }),
      ...encoded,
    ]);
    const attr = (ns: number, name: number, type: number, data: number) =>
      Buffer.concat([
        n(ns),
        n(name),
        n(0xffffffff),
        n(8, 2),
        Buffer.from([0, type]),
        n(data),
      ]);
    const tag = (name: number, attrs: Buffer[]) =>
      Buffer.concat([
        n(0x0102, 2),
        n(16, 2),
        n(36 + attrs.length * 20),
        n(1),
        n(0xffffffff),
        n(0xffffffff),
        n(name),
        n(20, 2),
        n(20, 2),
        n(attrs.length, 2),
        n(0, 2),
        n(0, 2),
        n(0, 2),
        ...attrs,
      ]);
    const nodes = [
      pool,
      tag(0, [
        attr(0xffffffff, 1, 3, 2),
        attr(6, 3, 0x10, version),
        attr(6, 4, 3, 5),
      ]),
      tag(7, [attr(6, 8, 0x10, 23)]),
    ];
    const manifest = Buffer.concat([
      n(3, 2),
      n(8, 2),
      n(8 + nodes.reduce((a, b) => a + b.length, 0)),
      ...nodes,
    ]);
    const name = Buffer.from('AndroidManifest.xml');
    // CRC32 is included so the fixture is also a well formed ZIP.
    let crc = 0xffffffff;
    for (const byte of manifest) {
      crc ^= byte;
      for (let i = 0; i < 8; i++)
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = Buffer.concat([
      n(0x04034b50),
      n(20, 2),
      n(0, 2),
      n(0, 2),
      n(0),
      n(crc),
      n(manifest.length),
      n(manifest.length),
      n(name.length, 2),
      n(0, 2),
      name,
      manifest,
    ]);
    const central = Buffer.concat([
      n(0x02014b50),
      n(20, 2),
      n(20, 2),
      n(0, 2),
      n(0, 2),
      n(0),
      n(crc),
      n(manifest.length),
      n(manifest.length),
      n(name.length, 2),
      n(0, 2),
      n(0, 2),
      n(0, 2),
      n(0, 2),
      n(0),
      n(0),
      name,
    ]);
    const eocd = Buffer.concat([
      n(0x06054b50),
      n(0),
      n(1, 2),
      n(1, 2),
      n(central.length),
      n(local.length),
      n(0, 2),
    ]);
    const hashes = [local, central, eocd].map((section) =>
      createHash('sha256')
        .update(Buffer.from([0xa5]))
        .update(n(section.length))
        .update(section)
        .digest(),
    );
    const digest = createHash('sha256')
      .update(Buffer.from([0x5a]))
      .update(n(3))
      .update(Buffer.concat(hashes))
      .digest();
    const signed = Buffer.concat([
      sequence(Buffer.concat([n(0x0103), field(digest)])),
      sequence(x509.raw),
      field(Buffer.alloc(0)),
    ]);
    const signer = Buffer.concat([
      field(signed),
      sequence(
        Buffer.concat([
          n(0x0103),
          field(sign('RSA-SHA256', signed, privateKey)),
        ]),
      ),
      field(x509.publicKey.export({ format: 'der', type: 'spki' })),
    ]);
    const blockValue = sequence(signer),
      pair = Buffer.concat([Buffer.alloc(8), n(0x7109871a), blockValue]);
    pair.writeBigUInt64LE(BigInt(pair.length - 8));
    const extra = Buffer.concat([
      Buffer.alloc(8),
      n(0xf05368c0),
      Buffer.from([1]),
    ]);
    extra.writeBigUInt64LE(BigInt(extra.length - 8));
    const pairs = unsupportedScheme ? Buffer.concat([pair, extra]) : pair;
    const size = Buffer.alloc(8);
    size.writeBigUInt64LE(BigInt(pairs.length + 24));
    const block = Buffer.concat([
      size,
      pairs,
      size,
      Buffer.from('APK Sig Block 42'),
    ]);
    const finalEocd = Buffer.from(eocd);
    finalEocd.writeUInt32LE(local.length + block.length, 16);
    return {
      bytes: Buffer.concat([local, block, central, finalEocd]),
      certificate: createHash('sha256').update(x509.raw).digest('hex'),
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
