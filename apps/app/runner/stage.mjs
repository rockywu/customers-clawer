import { execFileSync } from 'node:child_process';
import { existsSync, copyFileSync, cpSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = fileURLToPath(new URL('./dist/', import.meta.url));
const resolve = createRequire(import.meta.url).resolve;
writeFileSync(join(output, 'package.json'), '{"type":"module","private":true}\n');
copyFileSync(fileURLToPath(new URL('../../service/internal/control/publisher.pub', import.meta.url)), join(output, 'publisher.pub'));
copyFileSync(fileURLToPath(new URL('../../service/internal/control/diagnostic-codes.json', import.meta.url)), join(output, 'diagnostic-codes.json'));
const playwright = resolve('playwright/package.json');
for (const name of [
  'playwright',
  'playwright-core',
]) {
  const manifest =
    name === 'playwright-core'
      ? createRequire(playwright).resolve('playwright-core/package.json')
      : resolve(name + '/package.json');
  const dest = join(output, 'node_modules', name);
  mkdirSync(dest, { recursive: true });
  copyFileSync(manifest, join(dest, 'package.json'));
  const paths = [
        'lib',
        'index.js',
        'index.mjs',
        'LICENSE',
        'NOTICE',
        'ThirdPartyNotices.txt',
        'browsers.json',
        'bin',
      ];
  for (const part of paths) {
    const src = join(dirname(manifest), part);
    if (!existsSync(src)) continue;
    cpSync(src, join(dest, part), { recursive: true });
  }
}
const behaviors = fileURLToPath(new URL('../../service/scripts/behaviors/', import.meta.url));
execFileSync(process.execPath, [join(behaviors, 'build-workflow-host.mjs'), join(output, 'workflow-platform.mjs')], {
  stdio: 'inherit',
});

const binary = join(output, process.platform === 'win32' ? 'node.exe' : 'node');
copyFileSync(process.execPath, binary);
chmodSync(binary, 0o755);

const session = join(output, process.platform === 'win32' ? 'desktop-session.exe' : 'desktop-session');
execFileSync('go', ['build', '-o', session, './cmd/desktop-session'], {
  cwd: fileURLToPath(new URL('../../service/', import.meta.url)),
  stdio: 'inherit',
});

if (process.platform === 'darwin' && process.env.APPLE_SIGNING_IDENTITY) {
  const signing = ['--force', '--options', 'runtime', '--timestamp=none', '--sign', process.env.APPLE_SIGNING_IDENTITY];
  execFileSync('codesign', [...signing, '--entitlements',
    fileURLToPath(new URL('./node.entitlements.plist', import.meta.url)), binary], {stdio: 'inherit'});
  execFileSync('codesign', [...signing, session], {stdio: 'inherit'});
}
