import { createHash, verify } from 'node:crypto';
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
  // The shared login probe now supports XHS. Verify immutable v5 bytes
  // against their original publisher signature separately from new builds.
  const key = readFileSync(new URL('../../internal/control/publisher.pub', import.meta.url));
  for (const { entry, bytes, signature, sha256 } of historical) {
    const original = readFileSync(folder + '/programs/' + entry + '.js');
    assert.equal(original.length, bytes);
    assert.equal(createHash('sha256').update(original).digest('hex'), sha256);
    assert.ok(verify(null, Buffer.from(['clawer-program-v1', 5, entry, sha256].join('\n')), key, Buffer.from(signature, 'base64')), entry);
    const [platform, operation] = entry.split('.');
    const { code, modules } = await buildProgram(platform, operation, 6, json, folder, login);
    const size = Buffer.byteLength(code);
    total += size;
    if (operation === 'add' || operation === 'verify') {
      assert.ok(modules.some(p => p.endsWith('/local-login.ts')), entry);
      assert.ok(!modules.some(p => /(?:delivery|collection|outreach-chain)\.ts$/.test(p)), entry);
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

test('XHS only builds login and peer collection, without a dispatcher', async () => {
  const folder = fileURLToPath(new URL('../releases/5', import.meta.url));
  const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const login = json(folder + '/account-login.json');
  login.platforms.xhs = login.platforms.douyin;
  for (const op of ['add','verify','peer']) {
    const {code, modules} = await buildProgram('xhs', op, 6, json, folder, login);
    assert.ok(Buffer.byteLength(code) <= 512 * 1024);
    assert.equal(modules.some(p => p.endsWith('/xhs-peer.ts')), op === 'peer');
    assert.ok(!modules.some(p => p.endsWith('/outreach-chain.ts')));
  }
  for (const op of ['keyword','live']) {
    await assert.rejects(buildProgram('xhs', op, 6, json, folder, login), /Unsupported XHS entry/);
  }
});
