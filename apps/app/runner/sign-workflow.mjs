// Development/publisher command. This file and the private key are never staged.
import {createHash,createPublicKey,sign} from 'node:crypto';
import {mkdirSync,openSync,closeSync,readFileSync,readSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {maxScriptBytes,parseWorkflow} from './workflow.mjs';

if (process.argv.length === 3 && process.argv[2] === '--local-workflows') {
  for (const platform of ['douyin','kuaishou','xhs']) {
    for (const mode of platform === 'xhs' ? ['peer'] : ['keyword','peer','live']) {
      const entry = platform + '.' + mode;
      prepare(new URL(`../../../docs/workflow/entries/${platform}/${mode}.json`,import.meta.url),
        new URL(`../src-tauri/target/debug/workflows/${entry}.signed.json`,import.meta.url),entry);
    }
  }
} else if (process.argv.length === 3 && process.argv[2] === '--local-keyword') {
  prepare(new URL('../../../docs/workflow/examples/抖音关键词获客V2.json',import.meta.url),
    new URL('../src-tauri/target/debug/keyword.signed.json',import.meta.url),'douyin.keyword');
} else {
  if (process.argv.length !== 4) throw Error('Usage: node runner/sign-workflow.mjs SCRIPT.json SIGNED.json');
  prepare(process.argv[2],process.argv[3]);
}

function prepare(file,output,local) {
  const fd = openSync(file,'r');
  let raw;
  try {
    const buffer = Buffer.alloc(maxScriptBytes+1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd,buffer,offset,buffer.length-offset,null);
      if (!count) break;
      offset += count;
    }
    if (offset > maxScriptBytes) throw Error('Workflow is larger than 512 KiB');
    raw = buffer.subarray(0,offset);
  } finally {
    closeSync(fd);
  }
  const source = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
  const {doc,engine} = parseWorkflow(source);
  if (local && (doc.id !== local || engine !== 2)) throw Error('Expected matching V2 workflow');
  const key = readFileSync(join(homedir(),'.config/codex/secrets/customers-clawer-publisher.pem'));
  try {
    const expected = readFileSync(new URL('../../service/internal/control/publisher.pub',import.meta.url),'utf8');
    if (createPublicKey(key).export({type:'spki',format:'pem'}) !== expected) throw Error('Wrong publishing key');
    const sha256 = createHash('sha256').update(raw).digest('hex');
    const info = {entry:doc.id,revision:doc.version,engine,bytes:raw.length,sha256};
    const message = ['clawer-workflow-v1',info.entry,info.revision,info.engine,info.bytes,sha256].join('\n');
    const signature = sign(null,Buffer.from(message),key).toString('base64');
    if (local) mkdirSync(new URL('.',output),{recursive:true,mode:0o700});
    writeFileSync(output,JSON.stringify({...info,signature,source})+'\n',{flag:local?'w':'wx',mode:0o600});
    console.log(`${info.entry} ${info.revision} ${sha256}`);
  } finally {
    key.fill(0);
  }
}
