import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('.', import.meta.url));
await build({
  absWorkingDir: directory,
  entryPoints: ['runner/workflow-platform.ts'],
  outfile: process.argv[2],
  bundle: true, platform: 'node', target: 'node22', format: 'esm',
  alias: {
    'douyin-crawler/definition': './plugins/douyin-crawler/src/douyin.ts',
    'douyin-crawler': './plugins/douyin-crawler/src/index.ts',
    'playwright-tools/runtime': './plugins/playwright-tools/src/runtime.ts',
  },
  external: ['playwright'],
  logLevel: 'warning',
});
