import { createHash, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface Program {
  version: number;
  entry: string;
  sha256: string;
  signature: string;
  bytes: number;
  code: string;
}

// Only code approved with the separate, pinned publisher key may run here.
// The online service's envelope signature alone does not authorize executable code.
export async function loadProgram(program: Program, version: number, entry: string) {
  if (!program || !Number.isSafeInteger(version) || version < 2 || program.version !== version ||
      program.entry !== entry || typeof program.code !== 'string' || typeof program.signature !== 'string' ||
      program.bytes > 512 * 1024 || Buffer.byteLength(program.code) !== program.bytes)
    throw Error('SCRIPT_INVALID');
  const code = Buffer.from(program.code);
  const sha = createHash('sha256').update(code).digest('hex');
  const message = ['clawer-program-v1', version, entry, sha].join('\n');
  if (sha !== program.sha256 || !verify(null, Buffer.from(message),
      readFileSync(new URL('./publisher.pub', import.meta.url)), Buffer.from(program.signature, 'base64')))
    throw Error('SCRIPT_INVALID');
  const mod = await import('data:text/javascript;base64,' + code.toString('base64'));
  if (typeof mod.default !== 'function') throw Error('SCRIPT_INVALID');
  return mod.default as (host: object) => Promise<void>;
}
