import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('.', import.meta.url));
await build({
  absWorkingDir: directory,
  entryPoints: ['runner/workflow-platform.ts'],
  outfile: process.argv[2],
  bundle: true, platform: 'node', target: 'node22', format: 'esm',
  alias: {
    'kuaishou-crawler': './plugins/kuaishou-crawler/src/index.ts',
    'douyin-crawler': './plugins/douyin-crawler/src/index.ts',
    'playwright-tools/browser-waiting': './plugins/playwright-tools/src/browser-waiting.ts',
    'playwright-tools/runtime': './plugins/playwright-tools/src/runtime.ts',
  },
  external: ['playwright'],
  logLevel: 'warning',
});
