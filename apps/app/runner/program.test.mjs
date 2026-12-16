import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadProgram} from './dist/program.js';

const current = JSON.parse(readFileSync(new URL('../../service/scripts/current.json',import.meta.url),'utf8')).version;
const read = name => readFileSync(new URL('../../service/scripts/releases/'+current+'/programs/'+name,import.meta.url),'utf8');
for (const info of JSON.parse(read('index.json'))) {
  test(info.entry + ' loads the approved implementation only', async () => {
    const bundle = {...info,code:read(info.entry+'.js')};
    const entry = await loadProgram(bundle,info.version,info.entry);
    assert.equal(entry.name,info.entry.replace('.','_'));
    await assert.rejects(loadProgram(bundle,info.version,'other'),/SCRIPT_INVALID/);
    await assert.rejects(loadProgram({...bundle,code:'!'+bundle.code.slice(1)},info.version,info.entry),/SCRIPT_INVALID/);
    await assert.rejects(loadProgram({...bundle,signature:''},info.version,info.entry),/SCRIPT_INVALID/);
  });
}
