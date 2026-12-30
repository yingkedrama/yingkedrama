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
import {
  createVercelDaemonContext,
  createVercelGatewayContext,
  createVercelFunctionContext,
} from './vercel-context.mjs';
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
      assert.deepEqual(daemon.instances, { sin1: 1 });
      assert.equal(
        daemon.resources.requests.memory,
        service === 'payments' ? '1Gi' : '4Gi',
      );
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

test('Pro media context pairs four bounded task slots with four CPUs and isolated source', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sv-vercel-pro-'));
  try {
    const report = await createVercelDaemonContext(
      root,
      temp,
      'media-worker',
      'sin1',
      'pro',
    );
    const config = JSON.parse(
      await readFile(join(temp, 'vercel.json'), 'utf8'),
    );
    const daemon = config.daemons['media-worker'];
    assert.deepEqual(daemon.instances, { sin1: 1 });
    assert.equal(daemon.resources.requests.memory, '8Gi');
    assert.equal(daemon.terminationGracePeriodSeconds, 3600);
    const dockerfile = await readFile(join(temp, 'worker/Dockerfile'), 'utf8');
    assert.match(dockerfile, /ENV FFMPEG_THREADS=1 MEDIA_WORKER_CONCURRENCY=4/);
    assert.ok(
      report.files.every(
        (p) => !p.startsWith('apps/') || p.startsWith('apps/media-worker/'),
      ),
    );
    assert.doesNotMatch(dockerfile, /^ARG /m);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('Hobby contexts fit the free instance limit and preserve role isolation', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sv-vercel-hobby-'));
  try {
    for (const service of ['media-worker', 'payments']) {
      const destination = join(temp, service);
      await createVercelDaemonContext(
        root,
        destination,
        service,
        'sin1',
        'hobby',
      );
      const config = JSON.parse(
        await readFile(join(destination, 'vercel.json'), 'utf8'),
      );
      assert.deepEqual(config.daemons[service].instances, { sin1: 1 });
      assert.equal(
        config.daemons[service].resources.requests.memory,
        service === 'payments' ? '1Gi' : '2Gi',
      );
      const dockerfile = await readFile(
        join(destination, 'worker/Dockerfile'),
        'utf8',
      );
      if (service === 'media-worker')
        assert.match(dockerfile, /ENV FFMPEG_THREADS=1/);
      else assert.doesNotMatch(dockerfile, /FFMPEG_THREADS/);
    }
    await assert.rejects(
      createVercelDaemonContext(
        root,
        join(temp, 'invalid'),
        'media-worker',
        'iad1',
        'hobby',
      ),
      /region/,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('Vercel HTTP gateway uploads only the gateway context and keeps auth in Nginx', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sv-vercel-gateway-'));
  try {
    await assert.rejects(
      createVercelGatewayContext(root, temp, 'iad1'),
      /region/,
    );
    const report = await createVercelGatewayContext(root, temp);
    assert.ok(
      report.files.every((file) => file.startsWith('infra/images/gateway')),
    );
    const config = JSON.parse(
      await readFile(join(temp, 'vercel.json'), 'utf8'),
    );
    assert.equal(config.services.gateway.runtime, 'container');
    assert.equal(config.services.gateway.root, 'gateway');
    assert.equal(config.installCommand, undefined);
    assert.equal(config.buildCommand, undefined);
    assert.equal(config.env.PORT, '8080');
    assert.deepEqual(config.rewrites, [
      { source: '/(.*)', destination: { service: 'gateway' } },
    ]);
    const nginx = await readFile(
      join(temp, 'gateway/infra/images/gateway/nginx.conf'),
      'utf8',
    );
    assert.match(nginx, /auth_request \/_media_auth/);
    const dockerfile = await readFile(join(temp, 'gateway/Dockerfile'), 'utf8');
    assert.doesNotMatch(dockerfile, /^ARG /m);
    assert.match(dockerfile, /GATEWAY_PLATFORM=vercel/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('Vercel API, admin and creator uploads isolate their source contexts', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sv-function-context-'));
  try {
    for (const service of ['api', 'admin', 'creator']) {
      const destination = join(temp, service),
        report = await createVercelFunctionContext(root, destination, service);
      assert.equal(report.kind, 'functions');
      assert.ok(report.files.includes('apps/' + service + '/vercel.json'));
      assert.ok(
        report.files.every(
          (p) =>
            !p.startsWith('apps/') || p.startsWith('apps/' + service + '/'),
        ),
      );
      assert.ok(
        report.files.every(
          (p) => !/(^|\/)(?:\.local|\.env[^/]*|test|tests)(?:\/|$)/.test(p),
        ),
      );
      if (service !== 'api') {
        assert.ok(report.files.includes('packages/cast-editor/src/index.tsx'));
        assert.ok(report.files.includes('packages/cast-editor/src/styles.css'));
        assert.ok(
          report.files.includes('packages/cover-cropper/src/index.tsx'),
        );
        assert.ok(
          report.files.includes('packages/cover-cropper/src/styles.css'),
        );
      }
      if (service === 'api') {
        assert.ok(report.files.includes('apps/api/server.ts'));
        assert.ok(report.files.includes('apps/api/scripts/build-vercel.mjs'));
      }
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('payment cloud operations reject workspace uploads, mismatched daemons and escaping contexts before invoking the CLI', async () => {
  const parent = join(root, '.local/vercel');
  await mkdir(parent, { recursive: true });
  const context = await mkdtemp(join(parent, 'payments-scope-'));
  const outside = await mkdtemp(join(tmpdir(), 'sv-cloud-outside-'));
  const escape = context + '-escape';
  const invoke = (args) =>
    spawnSync(
      process.execPath,
      [
        join(root, 'scripts/infra.mjs'),
        'cloud',
        '--service',
        'payments',
        ...args,
      ],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 10000,
      },
    );
  try {
    const workspace = invoke(['deploy', '--prod', '--yes']);
    assert.notEqual(workspace.status, 0);
    assert.match(
      workspace.stderr,
      /Deployment requires an isolated generated context/,
    );
    await writeFile(
      join(context, 'vercel.json'),
      JSON.stringify({ daemons: { 'media-worker': {} } }),
    );
    const wrong = invoke(['--context', context, 'inspect', 'unused']);
    assert.notEqual(wrong.status, 0);
    assert.match(wrong.stderr, /Wrong deployment context/);
    await symlink(outside, escape);
    const traversal = invoke(['--context', escape, 'inspect', 'unused']);
    assert.notEqual(traversal.status, 0);
    assert.match(traversal.stderr, /Context is outside this service whitelist/);
  } finally {
    await rm(escape, { force: true });
    await rm(context, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
