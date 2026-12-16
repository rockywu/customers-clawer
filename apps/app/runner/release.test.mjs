import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRelease } from './dist/release.js';
import { crawlers } from './dist/platforms.mjs';

const scriptsRoot = new URL('../../service/scripts/releases/1/', import.meta.url);
const read = async (path) => JSON.parse(await readFile(new URL(path, scriptsRoot), 'utf8'));
const selector = 'input[data-test-search]';

test('signed release rules override each platform route without changing the built-in definitions', async () => {
  for (const [platform, crawler] of Object.entries(crawlers)) {
    const rules = await read('platforms/' + platform + '.json');
    for (const mode of ['keyword', 'peer', 'live']) {
      const flow = await read('flows/' + mode + '.json');
      const chain = crawler.chain(mode);
      const original = chain.search;
      const selectors = { ...rules[mode] };
      if (mode === 'keyword') selectors.search = selector;
      const result = applyRelease(chain, { scriptVersion: 2, scripts: { flow, selectors } });
      for (const [key,value] of Object.entries(selectors)) {
        assert.equal(result.chain[key], ['liveUser','liveText'].includes(key) ? value : 'css=' + value);
      }
      assert.equal(chain.search, original);
      assert.equal(result.timeout('account.verify'), 300000);
      if (mode === 'keyword') assert.equal(result.waits.search, 6000);
    }
  }
});
test('missing, cross-mode and executable selector syntax are rejected', async () => {
  const flow = await read('flows/keyword.json');
  const rules = await read('platforms/douyin.json');
  const chain = crawlers.douyin.chain('keyword');
  for (const scripts of [
    { flow, selectors: {} },
    { flow: { ...flow, mode: 'peer' }, selectors: rules.keyword },
    { flow, selectors: { ...rules.keyword, search: 'xpath=//input' } },
    { flow, selectors: { ...rules.keyword, search: 'input >> text=example' } },
  ]) assert.throws(() => applyRelease(chain, { scriptVersion: 2, scripts }), /SCRIPT_INVALID/);
});
