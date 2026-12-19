import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type AISettings = {
  target: string;
  send: boolean;
  strict: boolean;
  forbidden: string;
  rules: { condition: string }[];
};
export type Selection = { match: string; reason: string; demand: string; scenario: number; score: number };

// Only the task host talks to the loopback API. Neither credential is in the
// signed bundle, browser page, IPC response, diagnostic log or task JSON.
export async function infer(op: 'search' | 'analyze' | 'reply', input: object, signal: AbortSignal, requestId = randomUUID()) {
  if (op !== 'search' && op !== 'analyze' && op !== 'reply') throw Error('AI_INVALID');
  const body = JSON.stringify({ ...input, requestId });
  if (Buffer.byteLength(body) > 128 * 1024) throw Error('AI_INVALID');
  try {
    const token = (
      process.env.CUSTOMERS_CLAWER_TOKEN ||
      (await readFile(
        join(homedir(), '.config', 'codex', 'secrets', 'customers-clawer-service-token'),
        'utf8',
      ))
    ).trim();
    if (!token) throw Error('AI_OFFLINE');
    const response = await fetch('http://127.0.0.1:17836/api/' + op, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      redirect: 'error',
      body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(98000)]),
    });
    if (!response.ok)
      throw Error(
        response.status === 504 ? 'AI_UNKNOWN' : response.status === 502 ? 'AI_PROVIDER' : 'AI_INVALID',
      );
    return await response.json();
  } catch (err) {
    signal.throwIfAborted();
    if (err instanceof Error && err.message.startsWith('AI_')) throw err;
    throw Error(err instanceof Error && err.name === 'TimeoutError' ? 'AI_UNKNOWN' : 'AI_OFFLINE');
  }
}
