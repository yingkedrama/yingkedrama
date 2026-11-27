import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  rm,
  readFile,
  writeFile,
  mkdir,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createContext } from './image-context.mjs';
import { createVercelDaemonContext } from './vercel-context.mjs';
const root = resolve(new URL('../', import.meta.url).pathname);
test('every service context excludes other applications and credentials; source symlinks are rejected', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sv-context-'));
  const secret = join(root, 'apps/api/src/.env.image-sentinel'),
    link = join(root, 'apps/api/src/image-sentinel.ts');
  try {
    await writeFile(secret, 'SHORTVIDEO_BUILD_SENTINEL_SECRET');
    for (const service of ['api', 'admin', 'media-worker', 'gateway']) {
      const target = join(temp, service),
        files = await createContext(root, target, service);
      assert.ok(
        files.every(
          (path) =>
            !path.startsWith('apps/') ||
            path.startsWith('apps/' + service + '/'),
        ),
      );
      for (const path of files)
        assert.ok(
          !(await readFile(join(target, path))).includes(
            Buffer.from('SHORTVIDEO_BUILD_SENTINEL_SECRET'),
          ),
        );
    }
    await symlink('/etc/passwd', link);
    await assert.rejects(
      createContext(root, join(temp, 'symlink'), 'api'),
      /Symlinks/,
    );
  } finally {
    await rm(secret, { force: true });
    await rm(link, { force: true });
    await rm(temp, { recursive: true, force: true });
  }
});

test('image audit rejects a secret in a deleted historical layer and markers outside the app', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sv-image-audit-'));
  try {
    const fixture = String.raw`import io,json,tarfile,sys
folder=sys.argv[1]
for label,entries in [('safe',[('app/api.mjs',b'console.log("ready")')]),('secret',[('app/.env',b'PRIVATE_VALUE')]),('marker',[('tmp/unused.txt',b'SHORTVIDEO_BUILD_SENTINEL_UNRELATED')])]:
    layers=[]
    for names in [entries,[('app/.wh..env',b'')]]:
        buffer=io.BytesIO()
        with tarfile.open(fileobj=buffer,mode='w') as layer:
            for path,content in names:
                info=tarfile.TarInfo(path);info.size=len(content);layer.addfile(info,io.BytesIO(content))
        layers.append(buffer.getvalue())
    with tarfile.open(folder+'/'+label+'.tar','w') as image:
        manifest=json.dumps([{'Layers':['base.tar','runtime.tar']}]).encode()
        for name,data in [('manifest.json',manifest),('base.tar',layers[0]),('runtime.tar',layers[1])]:
            info=tarfile.TarInfo(name);info.size=len(data);image.addfile(info,io.BytesIO(data))
`;
    const generated = spawnSync('python3', ['-c', fixture, temp], {
      encoding: 'utf8',
    });
    assert.equal(generated.status, 0, generated.stderr);
    for (const label of ['safe', 'secret', 'marker']) {
      const report = join(temp, label + '.json');
      const result = spawnSync(
        'python3',
        [
          join(root, 'scripts/audit-image.py'),
          join(temp, label + '.tar'),
          'api',
          report,
        ],
        { encoding: 'utf8' },
      );
      assert.equal(result.status, label === 'safe' ? 0 : 1);
      const audit = JSON.parse(await readFile(report, 'utf8'));
      assert.equal(audit.layersChecked, 2);
      assert.equal(audit.passed, label === 'safe');
      if (label === 'secret') assert.ok(audit.violations.includes('app/.env'));
      if (label === 'marker')
        assert.ok(audit.violations.includes('tmp/unused.txt:sentinel'));
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('Vercel daemons build from the selected service whitelist without build secret arguments', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sv-vercel-'));
  try {
    for (const service of ['media-worker', 'payments']) {
      const destination = join(temp, service);
      const report = await createVercelDaemonContext(
        root,
        destination,
        service,
      );
      const config = JSON.parse(
        await readFile(join(destination, 'vercel.json'), 'utf8'),
      );
      const daemon = config.daemons[service];
      assert.equal(daemon.root, 'worker');
      assert.equal(daemon.entrypoint, 'Dockerfile');
      assert.equal(daemon.instances.iad1, 1);
      const app = service === 'payments' ? 'api' : service;
      assert.ok(
        report.files.every(
          (p) => !p.startsWith('apps/') || p.startsWith('apps/' + app + '/'),
        ),
      );
      const dockerfile = await readFile(
        join(destination, 'worker/Dockerfile'),
        'utf8',
      );
      assert.doesNotMatch(dockerfile, /^ARG /m);
      assert.match(dockerfile, /RUNTIME_SECRETS_FROM_ENV=vercel/);
      if (service === 'payments')
        assert.match(dockerfile, /CMD \["node","payments.mjs"\]/);
      else assert.match(dockerfile, /ffmpeg=7:5.1.9-0\+deb12u1/);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
