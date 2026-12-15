/** Pure scope gate; only the original post() continuation performs the manual wait. */
export function commentVerificationContinuation(state: {
  platform: string;
  path: string;
  risk: string;
  receiptObserved: boolean;
  canWait: boolean;
  canRestore: boolean;
  forwarded: boolean;
  /** Only the current matched, completed HTTP 200 JSON response with an empty body. */
  emptyResponseComplete: boolean;
}): 'continue' | 'wait-only' | 'stop' {
  if (
    state.platform !== 'douyin' ||
    state.path !== 'original_comment' ||
    state.risk !== 'verification' ||
    state.receiptObserved ||
    !state.canWait ||
    !state.canRestore
  )
    return 'stop';
  // The observed challenge and explicit manual gate authorize this narrow
  // continuation. Keep the ledger unknown until a positive receipt is observed.
  return state.forwarded && !state.emptyResponseComplete ? 'wait-only' : 'continue';
}
