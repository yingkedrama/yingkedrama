import { mkdir, readFile, realpath } from 'node:fs/promises';
import { join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import {
  deploymentBrand,
  scopedDirectory,
  expectedProject,
} from './cloud-brand.mjs';
const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const args = process.argv.slice(3).filter((arg) => arg !== '--');
const brand = deploymentBrand(args);
const service = args[0] === '--service' ? args[1] : undefined;
if (
  ![
    'api',
    'admin',
    'creator',
    'media-worker',
    'payments',
    'gateway',
    'web',
  ].includes(service)
)
  throw new Error(
    'Expected --service api|admin|creator|media-worker|payments|gateway|web',
  );
let position = 2;
const binding = join(scopedDirectory(root, 'cloud', brand), service);
const contextRoot = scopedDirectory(root, 'vercel', brand);
let directory = binding;
if (args[position] === '--context') {
  directory = resolve(root, args[position + 1] ?? '');
  position += 2;
  const actual = await realpath(directory);
  if (
    !new RegExp('^' + service + '-[a-zA-Z0-9_-]+$').test(
      relative(contextRoot, actual),
    )
  )
    throw new Error('Context is outside this service whitelist');
  directory = actual;
  const config = JSON.parse(
    await readFile(
      join(
        directory,
        ['api', 'admin', 'creator'].includes(service)
          ? 'apps/' + service + '/vercel.json'
          : 'vercel.json',
      ),
      'utf8',
    ),
  );
  if (
    !(['api', 'admin', 'creator'].includes(service)
      ? config.framework === (service === 'api' ? 'hono' : 'nextjs')
      : service === 'gateway'
        ? config.services?.gateway
        : service === 'web'
          ? config.framework === null && config.outputDirectory === 'public'
          : ['media-worker', 'payments'].includes(service) &&
            config.daemons?.[service])
  )
    throw new Error('Wrong deployment context');
}
const command = args.slice(position);
if (
  ![
    'link',
    'env',
    'redeploy',
    'promote',
    'inspect',
    'list',
    'logs',
    'deploy',
    'project',
    'integration',
    'api',
    'blob',
    'daemons',
  ].includes(command[0])
)
  throw new Error('Unsupported cloud operation');
if (
  command.some((arg) =>
    /^(?:--cwd|--scope|-S|--team|--project-id)(?:=|$)/.test(arg),
  )
)
  throw new Error('Cloud scope and directory are fixed by this checkout');
if (
  command[0] === 'daemons' &&
  !['ls', 'list', 'inspect', 'instances', 'logs', '--help'].includes(command[1])
)
  throw new Error('Unsupported daemon command');
const project = expectedProject(brand, service);
if (
  command[0] === 'link' &&
  (command[command.indexOf('--project') + 1] !== project ||
    command.filter((x) => x.startsWith('--project')).length !== 1)
)
  throw new Error('Unexpected brand project');
if (command[0] === 'deploy') {
  if (
    process.env.VERCEL_PROJECT_ID ||
    process.env.VERCEL_ORG_ID ||
    command.some((arg) =>
      /^--(?:project|prod-domain|local-config)(?:=|$)/.test(arg),
    )
  )
    throw new Error('Deployment target overrides are not allowed');
  const linked = JSON.parse(
    await readFile(join(directory, '.vercel/project.json'), 'utf8'),
  );
  const expected = JSON.parse(
    await readFile(join(binding, '.vercel/project.json'), 'utf8'),
  );
  if (
    !expected.projectId ||
    !expected.orgId ||
    expected.projectName !== project ||
    linked.projectName !== project ||
    linked.projectId !== expected.projectId ||
    linked.orgId !== expected.orgId
  )
    throw new Error(
      'Deployment context must link to the existing service project',
    );
}
if (command[0] === 'deploy' && directory === binding)
  throw new Error('Deployment requires an isolated generated context');
await mkdir(directory, { recursive: true, mode: 0o700 });
const result = spawnSync(
  'pnpm',
  [
    'dlx',
    'vercel@67.0.0',
    ...command,
    '--cwd',
    directory,
    '--scope',
    'yingkedrama',
  ],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1' },
  },
);
if (result.status !== 0) throw new Error('Scoped cloud operation failed');
