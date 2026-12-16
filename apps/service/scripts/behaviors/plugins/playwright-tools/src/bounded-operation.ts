/** A timeout never proves that the underlying browser operation completed. */
export async function boundedOperation<T>(
  operation: Promise<T>,
  timeoutMs: number,
  code: string,
  signal?: AbortSignal,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let aborted: (() => void) | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(code)), timeoutMs);
        aborted = () => reject(signal?.reason ?? new Error('PLATFORM_OPERATION_ABORTED'));
        if (signal?.aborted) aborted();
        else signal?.addEventListener('abort', aborted, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (aborted) signal?.removeEventListener('abort', aborted);
  }
}
