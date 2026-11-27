import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createContext, services } from './image-context.mjs';
const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const args = process.argv
  .slice(process.argv[2] === 'image-build' ? 3 : 2)
  .filter((a) => a !== '--');
const service = args[0] === '--service' ? args[1] : undefined;
if (![...services, 'all'].includes(service) || args.length !== 2)
  throw new Error(
    'Usage: pnpm image:build --service api|admin|media-worker|gateway|all',
  );
const project =
  'shortvideo-' + createHash('sha256').update(root).digest('hex').slice(0, 10);
function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    ...options,
  });
  if (result.status !== 0) throw new Error(command + ' failed');
  return result.stdout;
}
const reportDir = join(
  root,
  '.local/image-reports',
  new Date().toISOString().replace(/[:.]/g, '-'),
);
await mkdir(reportDir, { recursive: true, mode: 0o700 });
const selected = (service === 'all' ? services : [service]).flatMap((name) =>
  name === 'api' ? ['api', 'migration'] : [name],
);
for (const name of selected) {
  const temporary = await mkdtemp(join(tmpdir(), project + '-image-'));
  const image = project + '/' + name + ':local';
  try {
    const files = await createContext(
      root,
      temporary,
      name === 'migration' ? 'api' : name,
    );
    await writeFile(
      join(reportDir, name + '-context.json'),
      JSON.stringify({ service: name, files }, null, 2),
    );
    const dockerfile =
      'infra/images/' +
      (name === 'gateway' ? 'gateway' : name === 'admin' ? 'admin' : 'server') +
      '.Dockerfile';
    run('docker', [
      'build',
      '--provenance=false',
      ...(name === 'gateway'
        ? []
        : ['--target', name === 'migration' ? 'migration' : 'runtime']),
      '-f',
      join(temporary, dockerfile),
      '-t',
      image,
      temporary,
    ]);
    const archive = join(temporary, 'image.tar');
    run('docker', ['image', 'save', '--output', archive, image]);
    run('python3', [
      'scripts/audit-image.py',
      archive,
      name,
      join(reportDir, name + '-audit.json'),
    ]);
    const metadata = run('docker', ['image', 'inspect', image], {
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8',
    });
    const config = JSON.parse(metadata)[0];
    await writeFile(
      join(reportDir, name + '-image.json'),
      JSON.stringify(
        {
          id: config.Id,
          digests: config.RepoDigests,
          user: config.Config?.User,
        },
        null,
        2,
      ),
    );
    // Runtime dependency inventory is generated from the deployed tree, not the source workspace.
    const script = `const fs=require('fs'),p=require('path');const found=[];function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);if(e.isDirectory())walk(f);else if(e.name==='package.json'){try{const x=JSON.parse(fs.readFileSync(f));if(x.name&&x.version)found.push({name:x.name,version:x.version});}catch{}}}}walk('/app');console.log(JSON.stringify(found));`;
    if (name !== 'gateway') {
      const deps = run(
        'docker',
        [
          'run',
          '--rm',
          '--network',
          'none',
          '--read-only',
          '--cap-drop',
          'ALL',
          '--security-opt',
          'no-new-privileges',
          '--memory',
          '256m',
          '--pids-limit',
          '64',
          '--entrypoint',
          'node',
          image,
          '-e',
          script,
        ],
        { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' },
      );
      await writeFile(join(reportDir, name + '-dependencies.json'), deps);
    }
    run(process.execPath, ['scripts/infra.mjs', 'image-smoke', name, image]);
    console.log('Built, audited and smoke checked ' + name);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
console.log('Image reports: ' + reportDir);
