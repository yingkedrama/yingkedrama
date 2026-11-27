import { execFileSync } from 'node:child_process';
import { readFile, lstat } from 'node:fs/promises';

const paths = execFileSync('git', ['ls-files', '--cached', '-z'], {
  encoding: 'utf8',
})
  .split('\0')
  .filter(Boolean);
if (!paths.length) throw new Error('No staged/tracked files to audit');
const forbidden =
  /(?:^|\/)(?:\.env(?!\.example$)[^/]*|\.local|\.vercel|\.git|node_modules|unpackage|\.hbuilderx|\.next)(?:\/|$)|\.(?:pem|key|p12|pfx|keystore|jks|mobileprovision|provisionprofile|apk|ipa|log|tsbuildinfo)$/i;
const signatures = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{30,}/,
  /(?:sk_live_|rk_live_)[A-Za-z0-9]{12,}/,
  /AKIA[A-Z0-9]{16}/,
  /(?:postgres(?:ql)?|redis|rediss):\/\/[^\s"']*:[^\s@"']{16,}@/,
];
const failures = [];
for (const path of paths) {
  const info = await lstat(path);
  if (info.isSymbolicLink() || forbidden.test(path)) {
    failures.push(path + ': forbidden file or symlink');
    continue;
  }
  // Inspect the exact Git index, so an unstaged cleanup cannot hide a staged credential.
  const bytes = execFileSync('git', ['show', ':' + path], {
    maxBuffer: 32 * 1024 * 1024,
  });
  if (bytes.length > 25 * 1024 * 1024)
    failures.push(path + ': unexpectedly large file');
  if (
    !bytes.includes(0) &&
    signatures.some((pattern) => pattern.test(bytes.toString('utf8')))
  )
    failures.push(path + ': possible credential');
}
// Compare known generated local secrets without printing their values.
const secrets = new Set();
for (const path of ['.env.local', 'infra/docker/.env']) {
  let content;
  try {
    content = await readFile(path, 'utf8');
  } catch {
    continue;
  }
  for (const line of content.split(/\r?\n/)) {
    const pair =
      /^([A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|ACCESS_KEY)[A-Z0-9_]*)=(.+)$/.exec(
        line,
      );
    if (pair?.[2] && pair[2].length >= 16 && !pair[1].endsWith('_FILE'))
      secrets.add(pair[2]);
  }
}
for (const path of paths) {
  const bytes = execFileSync('git', ['show', ':' + path], {
    maxBuffer: 32 * 1024 * 1024,
  });
  if ([...secrets].some((secret) => bytes.includes(Buffer.from(secret))))
    failures.push(path + ': generated local secret');
}
if (failures.length)
  throw new Error(
    'Public repository audit failed:\n' + [...new Set(failures)].join('\n'),
  );
console.log(
  'Public repository audit passed for ' +
    paths.length +
    ' indexed files. No known credential patterns or generated local secrets found.',
);
