import {createHash, verify} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {engineVersion, parseWorkflow} from './workflow.mjs';

export type WorkflowPackage = {
  entry:string;
  revision:string;
  engine:number;
  bytes:number;
  sha256:string;
  signature:string;
  source:string;
};

export function loadWorkflow(file: WorkflowPackage, entry: string, expected: string) {
  if (!file || file.entry !== entry || file.sha256 !== expected || (file.engine !== 1 && file.engine !== engineVersion) ||
      typeof file.source !== 'string' || typeof file.signature !== 'string' || typeof file.revision !== 'string' ||
      !/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(file.revision) ||
      !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > 512*1024 ||
      Buffer.byteLength(file.source) !== file.bytes ||
      createHash('sha256').update(file.source).digest('hex') !== expected) throw Error('SCRIPT_INVALID');
  const message = ['clawer-workflow-v1',entry,file.revision,file.engine,file.bytes,expected].join('\n');
  if (!verify(null,Buffer.from(message),readFileSync(new URL('./publisher.pub',import.meta.url)),
      Buffer.from(file.signature,'base64'))) throw Error('SCRIPT_INVALID');
  const plan = parseWorkflow(file.source,entry);
  if (plan.engine !== file.engine || plan.doc.version !== file.revision) throw Error('SCRIPT_INVALID');
  return plan;
}
