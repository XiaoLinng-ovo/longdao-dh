export class RequestTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Request exceeded ${timeoutMs}ms`);
    this.name = 'RequestTimeoutError';
  }
}

// Bound both response headers and body, even if a transport ignores abort.
export async function withRequestDeadline<T>(timeoutMs: number, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new RequestTimeoutError(timeoutMs));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
