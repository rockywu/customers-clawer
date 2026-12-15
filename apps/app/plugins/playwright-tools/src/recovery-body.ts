import type { Response } from 'playwright';

export type ValueType =
  'missing' | 'null' | 'array' | 'object' | 'string' | 'number' | 'boolean' | 'other';
export const valueType = (value: unknown): ValueType =>
  value === undefined
    ? 'missing'
    : value === null
      ? 'null'
      : Array.isArray(value)
        ? 'array'
        : ['object', 'string', 'number', 'boolean'].includes(typeof value)
          ? (typeof value as ValueType)
          : 'other';
export type RecoveryBody = {
  value: unknown;
  result: 'json' | 'empty' | 'too-large' | 'timeout' | 'read-failed' | 'non-json';
  size: 'empty' | 'up-to-64k' | 'up-to-2m' | 'over-limit' | 'unknown';
  format: 'json-object' | 'json-array' | 'json-scalar' | 'ndjson' | 'sse' | 'other' | 'unknown';
  frames: number;
  status_type: ValueType;
  data_type: ValueType;
};
const empty = (
  result: RecoveryBody['result'],
  size: RecoveryBody['size'] = 'unknown',
): RecoveryBody => ({
  value: null,
  result,
  size,
  format: 'unknown',
  frames: 0,
  status_type: 'missing',
  data_type: 'missing',
});
const shape = (value: unknown) => {
  const object =
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return { status_type: valueType(object.status_code), data_type: valueType(object.data) };
};

/** Returned metadata never contains body text, arbitrary keys, identifiers or URLs. */
export async function readRecoveryBody(
  response: Response,
  limit: number,
  timeoutMs = 5000,
): Promise<RecoveryBody> {
  if (Number(response.headers()['content-length'] ?? 0) > limit)
    return empty('too-large', 'over-limit');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const bytes = await Promise.race([
      response.body(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(1, timeoutMs));
      }),
    ]);
    if (bytes === null) return empty('timeout');
    if (bytes.length > limit) return empty('too-large', 'over-limit');
    if (bytes.length === 0) return empty('empty', 'empty');
    const size = bytes.length <= 65536 ? ('up-to-64k' as const) : ('up-to-2m' as const);
    const text = bytes.toString('utf8');
    try {
      const value = JSON.parse(text) as unknown;
      return {
        value,
        result: 'json',
        size,
        format: Array.isArray(value)
          ? 'json-array'
          : value !== null && typeof value === 'object'
            ? 'json-object'
            : 'json-scalar',
        frames: 1,
        ...shape(value),
      };
    } catch {
      // Sample at most eight nonempty lines. These classifications are only
      // diagnostics: framed/partial JSON is never returned as acceptable data.
      const lines = text
        .split(/\r?\n/, 16)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 8);
      const sse = lines.some((line) => /^(?:data|event|id|retry):/.test(line));
      const payloads = sse
        ? lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim())
        : lines;
      const parsed: unknown[] = [];
      for (const payload of payloads) {
        try {
          parsed.push(JSON.parse(payload));
        } catch {
          break;
        }
      }
      return {
        value: null,
        result: 'non-json',
        size,
        format: sse
          ? 'sse'
          : payloads.length >= 2 && parsed.length === payloads.length
            ? 'ndjson'
            : 'other',
        frames: parsed.length,
        ...shape(parsed[0]),
      };
    }
  } catch {
    return empty('read-failed');
  } finally {
    clearTimeout(timer);
  }
}
