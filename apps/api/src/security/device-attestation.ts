import { createHash, createPublicKey, X509Certificate } from 'node:crypto';
import {
  Boolean as AsnBoolean,
  Enumerated,
  fromBER,
  Integer,
  OctetString,
  Sequence,
  Set,
} from 'asn1js';
import { Certificate, CertificateChainValidationEngine } from 'pkijs';
import { verifyAttestation } from 'node-app-attest';
import { decode } from 'cbor2';
import { z } from 'zod';
import { ApiError } from '../errors';

const base64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/);
export const attestationProof = z.discriminatedUnion('platform', [
  z
    .object({
      platform: z.literal('android'),
      chain: z.array(base64.max(8192)).min(2).max(8),
    })
    .strict(),
  z
    .object({
      platform: z.literal('ios'),
      keyId: base64.max(88),
      attestation: base64.max(24000),
      mediaPublicKey: z.string().regex(/^[A-Za-z0-9_-]{122}$/),
    })
    .strict(),
]);

export const deviceDigest = (value: string | Buffer) =>
  createHash('sha256').update(value).digest();

const denied = () =>
  new ApiError(403, 'DEVICE_UNTRUSTED', '无法验证此设备的应用或系统完整性');
let statusCache:
  | { expires: number; entries: Record<string, unknown> }
  | undefined;
let loadingStatus: Promise<Record<string, unknown>> | undefined;
async function androidCertificateStatus() {
  if (statusCache && statusCache.expires > Date.now())
    return statusCache.entries;
  loadingStatus ??= (async () => {
    try {
      const response = await fetch(
        'https://android.googleapis.com/attestation/status',
        {
          redirect: 'error',
          signal: AbortSignal.timeout(3500),
        },
      );
      if (!response.ok)
        throw new Error('Android attestation status unavailable');
      const { entries } = z
        .object({ entries: z.record(z.string(), z.unknown()) })
        .parse(await response.json());
      const maxAge = /(?:^|,)\s*max-age=(\d+)/i.exec(
        response.headers.get('cache-control') ?? '',
      );
      statusCache = {
        entries,
        expires: Date.now() + Math.min(Number(maxAge?.[1] ?? 300), 3600) * 1000,
      };
      return entries;
    } catch {
      throw new ApiError(
        503,
        'DEVICE_VERIFIER_UNAVAILABLE',
        '设备验证暂不可用，请稍后再试',
      );
    }
  })().finally(() => {
    loadingStatus = undefined;
  });
  return loadingStatus;
}

function sequence(bytes: Uint8Array) {
  const parsed = fromBER(bytes);
  if (parsed.offset !== bytes.length || !(parsed.result instanceof Sequence))
    throw denied();
  return parsed.result.valueBlock.value;
}

async function verifyAndroid(chain: string[], challenge: string) {
  const anchors = process.env.DEVICE_ANDROID_TRUST_ROOTS?.match(
    /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g,
  );
  const signingHashes = [
    process.env.APP_ANDROID_CERT_SHA256,
    process.env.DEVICE_ANDROID_PLAY_CERT_SHA256,
  ].filter((hash) => hash !== undefined && /^[a-f0-9]{64}$/.test(hash));
  const packageName = process.env.APP_ANDROID_PACKAGE_NAME;
  if (!anchors?.length || !packageName || !signingHashes.length)
    throw new ApiError(
      503,
      'DEVICE_VERIFIER_UNAVAILABLE',
      'Android 设备验证尚未配置',
    );
  const chainBytes = chain.map((raw) => Buffer.from(raw, 'base64'));
  const certs = chainBytes.map((raw) => Certificate.fromBER(raw));
  const [deviceCertificate] = certs;
  const trustedCerts = anchors.map((pem) =>
    Certificate.fromBER(new X509Certificate(pem).raw),
  );
  const validation = await new CertificateChainValidationEngine({
    certs: certs.reverse(),
    trustedCerts,
  }).verify();
  const path = validation.certificatePath;
  const leaf = path?.[0];
  if (
    !validation.result ||
    !path ||
    !leaf ||
    !chainBytes[0] ||
    leaf !== deviceCertificate
  )
    throw denied();
  const oid = '1.3.6.1.4.1.11129.2.1.17';
  const extensions = path.flatMap(
    (cert) => cert.extensions?.filter((ext) => ext.extnID === oid) ?? [],
  );
  // Only accept a leaf attestation, never a key signed by an already-attested key.
  const [extension] = extensions;
  if (
    extensions.length !== 1 ||
    !extension ||
    !leaf.extensions?.includes(extension)
  )
    throw denied();
  const fields = sequence(extension.extnValue.valueBlock.valueHexView);
  const [, attestationLevel, , keyLevel, nonce, , software, hardware] = fields;
  if (
    fields.length !== 8 ||
    !(attestationLevel instanceof Enumerated) ||
    ![1, 2].includes(attestationLevel.valueBlock.valueDec) ||
    !(keyLevel instanceof Enumerated) ||
    ![1, 2].includes(keyLevel.valueBlock.valueDec) ||
    !(nonce instanceof OctetString) ||
    !Buffer.from(nonce.valueBlock.valueHexView).equals(
      deviceDigest(challenge),
    ) ||
    !(software instanceof Sequence) ||
    !(hardware instanceof Sequence)
  )
    throw denied();
  const boot = hardware.valueBlock.value.find(
    (field) => field.idBlock.tagClass === 3 && field.idBlock.tagNumber === 704,
  );
  const app = [...software.valueBlock.value, ...hardware.valueBlock.value].find(
    (field) => field.idBlock.tagClass === 3 && field.idBlock.tagNumber === 709,
  );
  if (
    !boot?.idBlock.isConstructed ||
    !app?.idBlock.isConstructed ||
    !('value' in boot.valueBlock) ||
    !('value' in app.valueBlock) ||
    !Array.isArray(boot.valueBlock.value) ||
    !Array.isArray(app.valueBlock.value)
  )
    throw denied();
  const [trust] = boot.valueBlock.value;
  const [appId] = app.valueBlock.value;
  if (!(trust instanceof Sequence) || !(appId instanceof OctetString))
    throw denied();
  const [, locked, state] = trust.valueBlock.value;
  if (
    !(locked instanceof AsnBoolean) ||
    !locked.valueBlock.value ||
    !(state instanceof Enumerated) ||
    state.valueBlock.valueDec !== 0
  )
    throw denied();
  const [packages, digests] = sequence(appId.valueBlock.valueHexView);
  if (
    !(packages instanceof Set) ||
    packages.valueBlock.value.length !== 1 ||
    !(digests instanceof Set) ||
    digests.valueBlock.value.length !== 1
  )
    throw denied();
  const [appPackage] = packages.valueBlock.value;
  const [certDigest] = digests.valueBlock.value;
  if (!(appPackage instanceof Sequence) || !(certDigest instanceof OctetString))
    throw denied();
  const [name, version] = appPackage.valueBlock.value;
  if (
    !(name instanceof OctetString) ||
    Buffer.from(name.valueBlock.valueHexView).toString() !== packageName ||
    !(version instanceof Integer) ||
    !signingHashes.includes(
      Buffer.from(certDigest.valueBlock.valueHexView).toString('hex'),
    )
  )
    throw denied();
  const minimum = Number(process.env.DEVICE_ANDROID_MIN_VERSION ?? 1);
  if (
    !Number.isSafeInteger(minimum) ||
    minimum < 1 ||
    version.valueBlock.valueDec < minimum
  )
    throw denied();
  const status = await androidCertificateStatus();
  if (
    path.some((cert) =>
      Object.hasOwn(
        status,
        Buffer.from(cert.serialNumber.valueBlock.valueHexView)
          .toString('hex')
          .replace(/^0+/, ''),
      ),
    )
  )
    throw denied();
  return new X509Certificate(chainBytes[0]).publicKey;
}

const iosAppPolicy = () => {
  const teamIdentifier = process.env.DEVICE_IOS_TEAM_ID;
  const bundleIdentifier = process.env.DEVICE_IOS_BUNDLE_ID;
  const allowedBundleVersions = process.env.DEVICE_IOS_ALLOWED_BUILDS?.split(
    ',',
  )
    .map((value) => value.trim())
    .filter((value) => /^\d+(?:\.\d+){0,2}$/.test(value));
  if (!teamIdentifier || !bundleIdentifier || !allowedBundleVersions?.length)
    throw new ApiError(
      503,
      'DEVICE_VERIFIER_UNAVAILABLE',
      'iOS 设备验证尚未配置',
    );
  const allowedValidationCategories =
    process.env.DEVICE_IOS_ALLOW_TESTFLIGHT === 'true' ? [2, 4] : [4];
  return {
    teamIdentifier,
    bundleIdentifier,
    allowedValidationCategories,
    allowedBundleVersions,
  };
};

export function iosAssertionPolicy(assertion: Buffer) {
  const policy = iosAppPolicy();
  const object: unknown = decode(assertion);
  const data = z
    .object({ authenticatorData: z.instanceof(Uint8Array) })
    .parse(object).authenticatorData;
  // App Attest assertions have a 37-byte fixed header, followed by the CBOR extensions.
  const extensions: unknown = decode(data.subarray(37));
  const {
    apple_validation_category_01: category,
    apple_bundle_version_01: version,
  } = z
    .object({
      apple_validation_category_01: z.instanceof(Uint8Array),
      apple_bundle_version_01: z.string(),
    })
    .parse(extensions);
  if (
    category.byteLength !== 4 ||
    !policy.allowedValidationCategories.includes(
      Buffer.from(category).readUInt32LE(),
    ) ||
    !policy.allowedBundleVersions.includes(version)
  )
    throw denied();
  return policy;
}

export async function verifyDeviceAttestation(
  proof: z.infer<typeof attestationProof>,
  challenge: string,
) {
  try {
    const key =
      proof.platform === 'android'
        ? await verifyAndroid(proof.chain, challenge)
        : await (async () => {
            const {
              teamIdentifier,
              bundleIdentifier,
              allowedValidationCategories,
              allowedBundleVersions,
            } = iosAppPolicy();
            const attested = verifyAttestation({
              attestation: Buffer.from(proof.attestation, 'base64'),
              challenge: challenge + '\n' + proof.mediaPublicKey,
              keyId: proof.keyId,
              teamIdentifier,
              bundleIdentifier,
              allowDevelopmentEnvironment: false,
              authenticatorExtensions: {
                allowedValidationCategories,
                allowedBundleVersions,
                required: true,
              },
            });
            return createPublicKey(attested.publicKey);
          })();
    const mediaKey =
      proof.platform === 'android'
        ? key
        : createPublicKey({
            key: Buffer.from(proof.mediaPublicKey, 'base64url'),
            type: 'spki',
            format: 'der',
          });
    for (const publicKey of [key, mediaKey])
      if (
        publicKey.asymmetricKeyType !== 'ec' ||
        publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
      )
        throw denied();
    return {
      publicKey: key
        .export({ type: 'spki', format: 'der' })
        .toString('base64url'),
      mediaPublicKey: mediaKey
        .export({ type: 'spki', format: 'der' })
        .toString('base64url'),
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw denied();
  }
}
