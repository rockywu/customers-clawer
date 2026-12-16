/** Classify transport facts without retaining headers, URLs or error messages. */
export function responseLength(
  value: string | undefined,
): 'missing' | 'zero' | 'positive' | 'too-large' | 'invalid' {
  if (value === undefined) return 'missing';
  if (!/^\d+$/.test(value)) return 'invalid';
  const length = Number(value);
  if (!Number.isSafeInteger(length)) return 'invalid';
  return length > 131072 ? 'too-large' : length === 0 ? 'zero' : 'positive';
}

export function networkFailure(
  value: string | undefined,
): 'aborted' | 'blocked' | 'connection' | 'timeout' | 'other' {
  if (value === 'net::ERR_ABORTED') return 'aborted';
  if (value === 'net::ERR_BLOCKED_BY_CLIENT' || value === 'net::ERR_BLOCKED_BY_RESPONSE')
    return 'blocked';
  if (value === 'net::ERR_TIMED_OUT' || value === 'net::ERR_CONNECTION_TIMED_OUT') return 'timeout';
  if (
    value === 'net::ERR_CONNECTION_CLOSED' ||
    value === 'net::ERR_CONNECTION_RESET' ||
    value === 'net::ERR_CONNECTION_REFUSED' ||
    value === 'net::ERR_INTERNET_DISCONNECTED' ||
    value === 'net::ERR_NAME_NOT_RESOLVED'
  )
    return 'connection';
  return 'other';
}
