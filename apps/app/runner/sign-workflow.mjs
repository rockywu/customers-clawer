// Development/publisher command. This file and the private key are never staged.
import {createHash,createPublicKey,sign} from 'node:crypto';
import {openSync,closeSync,readFileSync,readSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {engineVersion,maxScriptBytes,parseWorkflow} from './workflow.mjs';

const [file,output] = process.argv.slice(2);
if (!file || !output) throw Error('Usage: node runner/sign-workflow.mjs SCRIPT.json SIGNED.json');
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
const {doc} = parseWorkflow(source);
const key = readFileSync(join(homedir(),'.config/codex/secrets/customers-clawer-publisher.pem'));
try {
  const expected = readFileSync(new URL('../../service/internal/control/publisher.pub',import.meta.url),'utf8');
  if (createPublicKey(key).export({type:'spki',format:'pem'}) !== expected) throw Error('Wrong publishing key');
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const info = {entry:doc.id,revision:doc.version,engine:engineVersion,bytes:raw.length,sha256};
  const message = ['clawer-workflow-v1',info.entry,info.revision,info.engine,info.bytes,sha256].join('\n');
  const signature = sign(null,Buffer.from(message),key).toString('base64');
  writeFileSync(output,JSON.stringify({...info,signature,source})+'\n',{flag:'wx',mode:0o600});
  console.log(`${info.entry} ${info.revision} ${sha256}`);
} finally {
  key.fill(0);
}
