import { createHash, verify, X509Certificate } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { ApiError } from '../errors';

const fail = () =>
  new ApiError(400, 'INVALID_APK', '安装包签名、结构或版本信息无效');
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
class Reader {
  offset = 0;
  constructor(readonly bytes: Buffer) {}
  uint() {
    if (this.offset + 4 > this.bytes.length) throw fail();
    const n = this.bytes.readUInt32LE(this.offset);
    this.offset += 4;
    return n;
  }
  field() {
    const n = this.uint();
    if (n > this.bytes.length - this.offset) throw fail();
    const b = this.bytes.subarray(this.offset, this.offset + n);
    this.offset += n;
    return b;
  }
  done() {
    if (this.offset !== this.bytes.length) throw fail();
  }
}
const fields = (b: Buffer) => {
  const r = new Reader(b),
    out: Buffer[] = [];
  while (r.offset < b.length) {
    if (out.length >= 10000) throw fail();
    out.push(r.field());
  }
  return out;
};

// Deliberately accepts one RSA/SHA-256 v2 signer, the current DCloud release format.
// Unsupported algorithms/rotation fail closed; expand only with signed fixtures.
export function inspectApk(bytes: Buffer) {
  try {
    if (bytes.length < 100 || bytes.length > 64 * 1024 * 1024) throw fail();
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
      if (
        bytes.readUInt32LE(i) === 0x06054b50 &&
        i + 22 + bytes.readUInt16LE(i + 20) === bytes.length
      ) {
        end = i;
        break;
      }
    if (
      end < 0 ||
      bytes.readUInt32LE(end + 4) !== 0 ||
      bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10)
    )
      throw fail();
    const central = bytes.readUInt32LE(end + 16);
    if (
      central + bytes.readUInt32LE(end + 12) !== end ||
      central < 32 ||
      bytes.subarray(central - 16, central).toString() !== 'APK Sig Block 42'
    )
      throw fail();
    const size = Number(bytes.readBigUInt64LE(central - 24)),
      start = central - size - 8;
    if (
      !Number.isSafeInteger(size) ||
      start < 0 ||
      bytes.readBigUInt64LE(start) !== BigInt(size)
    )
      throw fail();
    let offset = start + 8,
      block: Buffer | undefined;
    while (offset < central - 24) {
      const n = Number(bytes.readBigUInt64LE(offset));
      offset += 8;
      if (!Number.isSafeInteger(n) || n < 4 || offset + n > central - 24)
        throw fail();
      // Do not partially validate a higher signing scheme we do not support.
      if ([0xf05368c0, 0x1b93ad61].includes(bytes.readUInt32LE(offset)))
        throw fail();
      if (bytes.readUInt32LE(offset) === 0x7109871a) {
        if (block) throw fail();
        block = bytes.subarray(offset + 4, offset + n);
      }
      offset += n;
    }
    if (offset !== central - 24 || !block) throw fail();
    const wrapper = new Reader(block),
      signers = fields(wrapper.field());
    wrapper.done();
    if (signers.length !== 1 || !signers[0]) throw fail();
    const signer = new Reader(signers[0]),
      signed = signer.field(),
      signatures = fields(signer.field()),
      pub = signer.field();
    signer.done();
    const data = new Reader(signed),
      digests = fields(data.field()),
      certs = fields(data.field());
    if (data.field().length !== 0) throw fail();
    // DCloud/apksig emits a final empty reserved field inside signed data.
    if (
      data.offset + 4 === signed.length &&
      signed.readUInt32LE(data.offset) === 0
    )
      data.uint();
    data.done();
    if (
      !certs[0] ||
      signatures.length !== 1 ||
      digests.length !== 1 ||
      signatures.length > 16
    )
      throw fail();
    const cert = new X509Certificate(certs[0]);
    if (!cert.publicKey.export({ format: 'der', type: 'spki' }).equals(pub))
      throw fail();
    let expected: Buffer | undefined, signature: Buffer | undefined;
    for (let i = 0; i < signatures.length; i++) {
      const s = new Reader(signatures[i] ?? Buffer.alloc(0)),
        d = new Reader(digests[i] ?? Buffer.alloc(0));
      const alg = s.uint();
      if (d.uint() !== alg) throw fail();
      const sig = s.field(),
        hash = d.field();
      s.done();
      d.done();
      if (alg === 0x0103) {
        if (signature) throw fail();
        signature = sig;
        expected = hash;
      }
    }
    if (
      !signature ||
      !expected ||
      !verify('RSA-SHA256', signed, cert.publicKey, signature)
    )
      throw fail();
    const eocd = Buffer.from(bytes.subarray(end));
    eocd.writeUInt32LE(start, 16);
    const hashes: Buffer[] = [];
    for (const section of [
      bytes.subarray(0, start),
      bytes.subarray(central, end),
      eocd,
    ])
      for (let i = 0; i < section.length; i += 1048576) {
        const part = section.subarray(i, i + 1048576);
        hashes.push(
          createHash('sha256')
            .update(Buffer.from([0xa5]))
            .update(u32(part.length))
            .update(part)
            .digest(),
        );
      }
    const actual = createHash('sha256')
      .update(Buffer.from([0x5a]))
      .update(u32(hashes.length));
    for (const h of hashes) actual.update(h);
    if (!actual.digest().equals(expected)) throw fail();
    let manifest: Buffer | undefined;
    offset = central;
    const entries = bytes.readUInt16LE(end + 10);
    if (entries > 20000) throw fail();
    for (let i = 0; i < entries; i++) {
      if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50)
        throw fail();
      const nameLength = bytes.readUInt16LE(offset + 28),
        extra = bytes.readUInt16LE(offset + 30),
        comment = bytes.readUInt16LE(offset + 32),
        next = offset + 46 + nameLength + extra + comment;
      if (next > end) throw fail();
      const name = bytes
        .subarray(offset + 46, offset + 46 + nameLength)
        .toString('utf8');
      if (name === 'AndroidManifest.xml') {
        if (manifest || bytes.readUInt16LE(offset + 8) & 1) throw fail();
        const method = bytes.readUInt16LE(offset + 10),
          compressed = bytes.readUInt32LE(offset + 20),
          expanded = bytes.readUInt32LE(offset + 24),
          local = bytes.readUInt32LE(offset + 42);
        if (
          expanded > 1048576 ||
          local + 30 > start ||
          bytes.readUInt32LE(local) !== 0x04034b50
        )
          throw fail();
        const payload =
          local +
          30 +
          bytes.readUInt16LE(local + 26) +
          bytes.readUInt16LE(local + 28);
        if (payload + compressed > start) throw fail();
        const raw = bytes.subarray(payload, payload + compressed);
        manifest =
          method === 0
            ? raw
            : method === 8
              ? inflateRawSync(raw, { maxOutputLength: 1048576 })
              : undefined;
        if (!manifest || manifest.length !== expanded) throw fail();
      }
      offset = next;
    }
    if (offset !== end || !manifest) throw fail();
    return {
      ...readManifest(manifest),
      certificateSha256: createHash('sha256').update(certs[0]).digest('hex'),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw fail();
  }
}
function readManifest(b: Buffer) {
  if (b.readUInt16LE(0) !== 3 || b.readUInt32LE(4) !== b.length) throw fail();
  let pos = b.readUInt16LE(2),
    strings: string[] = [],
    packageName = '',
    versionName = '',
    versionCode = 0,
    minSdk = 1,
    debuggable = false;
  const str = (i: number) => {
    const v = strings[i];
    if (v === undefined) throw fail();
    return v;
  };
  const length8 = (at: number): [number, number] =>
    b[at] !== undefined && (b[at] ?? 0) & 0x80
      ? [((b[at] ?? 0) & 0x7f) * 256 + (b[at + 1] ?? 0), at + 2]
      : [b[at] ?? 0, at + 1];
  while (pos < b.length) {
    const type = b.readUInt16LE(pos),
      header = b.readUInt16LE(pos + 2),
      size = b.readUInt32LE(pos + 4);
    if (size < header || header < 8 || pos + size > b.length) throw fail();
    if (type === 1) {
      const count = b.readUInt32LE(pos + 8),
        flags = b.readUInt32LE(pos + 16),
        base = pos + b.readUInt32LE(pos + 20);
      if (count > 20000 || pos + header + count * 4 > pos + size) throw fail();
      strings = [];
      for (let i = 0; i < count; i++) {
        let at = base + b.readUInt32LE(pos + header + i * 4),
          len: number;
        if (flags & 0x100) {
          [, at] = length8(at);
          [len, at] = length8(at);
          if (at + len >= pos + size) throw fail();
          strings.push(b.subarray(at, at + len).toString('utf8'));
        } else {
          len = b.readUInt16LE(at);
          at += 2;
          if (len & 0x8000) {
            len = (len & 0x7fff) * 65536 + b.readUInt16LE(at);
            at += 2;
          }
          if (at + len * 2 + 2 > pos + size) throw fail();
          strings.push(b.subarray(at, at + len * 2).toString('utf16le'));
        }
      }
    } else if (type === 0x0102) {
      const tag = str(b.readUInt32LE(pos + 20)),
        attrStart = b.readUInt16LE(pos + 24),
        attrSize = b.readUInt16LE(pos + 26),
        count = b.readUInt16LE(pos + 28);
      if (attrSize < 20 || count > 1000) throw fail();
      for (let i = 0; i < count; i++) {
        const at = pos + 16 + attrStart + i * attrSize;
        if (at + 20 > pos + size) throw fail();
        const namespace = b.readUInt32LE(at),
          name = str(b.readUInt32LE(at + 4)),
          raw = b.readUInt32LE(at + 8),
          kind = b[at + 15],
          data = b.readUInt32LE(at + 16);
        const value =
          raw !== 0xffffffff ? str(raw) : kind === 3 ? str(data) : data;
        const android =
          namespace !== 0xffffffff &&
          str(namespace) === 'http://schemas.android.com/apk/res/android';
        if (
          tag === 'manifest' &&
          name === 'package' &&
          namespace === 0xffffffff
        )
          packageName = String(value);
        if (tag === 'manifest' && android && name === 'versionName')
          versionName = String(value);
        if (tag === 'manifest' && android && name === 'versionCode')
          versionCode = Number(value);
        if (
          tag === 'manifest' &&
          android &&
          name === 'versionCodeMajor' &&
          Number(value) !== 0
        )
          throw fail();
        if (tag === 'uses-sdk' && android && name === 'minSdkVersion')
          minSdk = Number(value);
        if (
          tag === 'application' &&
          android &&
          (name === 'debuggable' || name === 'testOnly') &&
          Number(value) !== 0
        )
          debuggable = true;
      }
    }
    pos += size;
  }
  if (
    !packageName ||
    !versionName ||
    !Number.isSafeInteger(versionCode) ||
    versionCode < 1 ||
    !Number.isSafeInteger(minSdk) ||
    minSdk < 1 ||
    debuggable
  )
    throw fail();
  return { packageName, versionName, versionCode, minSdk };
}
