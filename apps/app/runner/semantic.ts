import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { CustomerProfile, Fit } from './profile.js';

export type AISettings = {
  profile?: CustomerProfile;
  target: string;
  send: boolean;
  strict: boolean;
  forbidden: string;
  rules: { condition: string }[];
};
export type Selection = { fit?: Fit; match: string; reason: string; demand: string; scenario: number; score: number };

export type Operation = 'search' | 'analyze' | 'reply';
type RequestOperation = Operation | 'inbox-reply';
export type Probe = { op: RequestOperation; requestId: string; digest: string };
export function request(op: RequestOperation, input: object, requestId: string = randomUUID()) {
  if (!['search','analyze','reply','inbox-reply'].includes(op)) throw Error('AI_INVALID');
  const body = JSON.stringify({ ...input, requestId });
  if (Buffer.byteLength(body) > 128 * 1024) throw Error('AI_INVALID');
  return {body, probe: {op, requestId, digest: createHash('sha256').update(body).digest('hex')}};
}

const reasons: Record<string,string> = {
  unauthorized:'AI_AUTH', minimax_auth_failed:'AI_AUTH', minimax_quota:'AI_QUOTA',
  service_busy:'AI_BUSY', minimax_rate_limited:'AI_BUSY', minimax_offline:'AI_OFFLINE',
  invalid_model_output:'AI_OUTPUT', model_output_truncated:'AI_OUTPUT', model_output_incomplete:'AI_OUTPUT',
  minimax_unavailable:'AI_PROVIDER', minimax_result_unknown:'AI_UNKNOWN',
  in_progress:'AI_PENDING', receipt_missing:'AI_MISSING', request_id_conflict:'AI_CONFLICT',
  invalid_input:'AI_INVALID', invalid_json:'AI_INVALID', invalid_body:'AI_INVALID', invalid_request_id:'AI_INVALID',
};

// Only the host has the credential. An ambiguous transport error after
// dispatch must never be treated as proof that the model was not called.
export async function post(path: RequestOperation | 'receipt' | 'profile', body: string, signal: AbortSignal,
                           timeout = 98000, beforePost?: () => void) {
  signal.throwIfAborted();
  let token: string;
  try {
    token = (process.env.CUSTOMERS_CLAWER_TOKEN || await readFile(
      join(homedir(), '.config', 'codex', 'secrets', 'customers-clawer-service-token'), 'utf8',
    )).trim();
  } catch {
    throw Error('AI_AUTH');
  }
  if (!token) throw Error('AI_AUTH');
  signal.throwIfAborted();
  beforePost?.();
  try {
    const response = await fetch('http://127.0.0.1:17836/api/' + path, {
      method:'POST', headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      redirect:'error', body, signal:AbortSignal.any([signal,AbortSignal.timeout(timeout)]),
    });
    const data = await response.json();
    if (!response.ok) {
      const reason = data?.error;
      if (path === 'inbox-reply' && reason === 'minimax_offline') throw Error('AI_UPSTREAM_OFFLINE');
      // Old profile handlers reject the extra platform field before calling the provider.
      if (path === 'profile' && response.status === 400 && reason === 'invalid_json') throw Error('AI_PROFILE_SCHEMA');
      throw Error(typeof reason === 'string' && Object.hasOwn(reasons,reason) ? reasons[reason] : 'AI_UNKNOWN');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('AI_UNKNOWN');
    return data;
  } catch (err) {
    signal.throwIfAborted();
    if (err instanceof Error && err.message.startsWith('AI_')) throw err;
    if (err instanceof Error && (err.cause as NodeJS.ErrnoException)?.code === 'ECONNREFUSED')
      // A refused lookup proves nothing about the earlier inference.
      throw Error(path === 'receipt' ? 'AI_TRANSPORT' : 'AI_OFFLINE');
    throw Error('AI_TRANSPORT');
  }
}

export function infer(op: Operation, input: object, signal: AbortSignal, requestId?: string) {
  return post(op,request(op,input,requestId).body,signal);
}
