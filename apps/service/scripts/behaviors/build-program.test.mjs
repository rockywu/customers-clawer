import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildProgram } from './build-program.mjs';

test('each entry includes only the platform delivery it can use', async () => {
  const folder = fileURLToPath(new URL('../releases/5', import.meta.url));
  const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const login = json(folder + '/account-login.json');
  const historical = json(folder + '/programs/index.json');
  let total = 0;
  for (const { entry, bytes } of historical) {
    const [platform, operation] = entry.split('.');
    const { code, modules } = await buildProgram(platform, operation, 5, json, folder, login);
    const size = Buffer.byteLength(code);
    total += size;
    if (operation === 'add' || operation === 'verify') {
      assert.equal(code, readFileSync(folder + '/programs/' + entry + '.js', 'utf8'), entry);
      continue;
    }
    const douyinContact = platform === 'douyin' && operation !== 'live';
    assert.equal(modules.some((p) => p.endsWith('/douyin-chat.ts')), douyinContact, entry);
    assert.equal(modules.some((p) => p.endsWith('/outreach-chain.ts')), operation !== 'live', entry);
    if (platform === 'kuaishou') {
      assert.ok(modules.every((p) => !p.includes('/douyin-crawler/')), entry);
    }
    if (!douyinContact) assert.ok(size < bytes, entry);
    console.log(`${entry} ${bytes} → ${size} bytes`);
  }
  console.log(`total ${historical.reduce((sum, entry) => sum + entry.bytes, 0)} → ${total} bytes`);
});
