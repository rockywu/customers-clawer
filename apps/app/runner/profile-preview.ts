import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {post} from './semantic.js';
import {redact} from './profile.js';

// A short-lived private child keeps the model request off the session
// heartbeat pipe. Input is a single user description, never a script.
try {
  const target = redact(readFileSync(0, 'utf8'));
  if (!target || Array.from(target).length > 1000) throw Error('AI_INVALID');
  const result = await post('profile', JSON.stringify({target,requestId:randomUUID()}), AbortSignal.timeout(98000));
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  const code = error instanceof Error ? error.message : '';
  process.stdout.write(JSON.stringify({error:/^AI_[A-Z_]+$/.test(code) ? code : 'AI_UNKNOWN'}));
}
