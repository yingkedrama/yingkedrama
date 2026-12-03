import { mkdir, access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
const home =
  process.env.HBUILDERX_HOME ??
  '/Applications/HBuilderX.app/Contents/HBuilderX';
const javaHome = resolve(home, 'plugins/amazon-corretto');
const kotlin = resolve(home, 'plugins/uniapp-runextension/kotlinc/bin/kotlinc');
await access(kotlin);
const output = resolve('.local/android-update-tests');
await mkdir(output, { recursive: true, mode: 0o700 });
const jar = resolve(output, 'transfer-tests.jar');
const env = { ...process.env, JAVA_HOME: javaHome };
execFileSync(
  kotlin,
  [
    'apps/mobile/uni_modules/yingke-update/utssdk/app-android/UpdateTransfer.kt',
    'apps/mobile/test/native/UpdateTransferTest.kt',
    '-include-runtime',
    '-d',
    jar,
  ],
  { env, stdio: 'inherit' },
);
execFileSync(
  resolve(javaHome, 'bin/java'),
  ['--add-modules', 'jdk.httpserver', '-jar', jar, output],
  { env, stdio: 'inherit' },
);
