export class ApiResponseError extends Error {
  constructor(message: string, public readonly status?: number, public readonly requestId?: string) {
    super(message);
    this.name = 'ApiResponseError';
  }
}

function delay(milliseconds: number, signal?: AbortSignal | null): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason ?? new DOMException('Aborted', 'AbortError')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, milliseconds);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Retry only reads, never task submission, billing, confirmation or generation retry. */
export async function fetchApiJson<T>(url: string, init: RequestInit = {}, fetchImpl = fetch): Promise<{ response: Response; body: T }> {
  const read = ['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase());
  const maxRetries = read ? 3 : 0;
  for (let attempt = 0; ; attempt++) {
    init.signal?.throwIfAborted();
    let failure: ApiResponseError;
    let retryable = false;
    try {
      const response = await fetchImpl(url, init);
      let body: T;
      try { body = await response.json() as T; }
      catch {
        init.signal?.throwIfAborted();
        failure = new ApiResponseError('服务返回了非 JSON 响应（HTTP ' + response.status + '），可能被网关拦截或暂时不可用', response.status, response.headers.get('x-request-id') ?? undefined);
        retryable = response.ok || [403, 408, 429, 500, 502, 503, 504].includes(response.status);
        if (!read || !retryable || attempt >= maxRetries) throw failure;
        await delay(400 * 2 ** attempt, init.signal);
        continue;
      }
      // JSON 401/403 are real authentication/permission errors, not proxy failures.
      if (![408, 429, 500, 502, 503, 504].includes(response.status) || !read || attempt >= maxRetries) return { response, body };
      failure = new ApiResponseError('服务暂时不可用（HTTP ' + response.status + '）', response.status, response.headers.get('x-request-id') ?? undefined);
      retryable = true;
    } catch (error) {
      init.signal?.throwIfAborted();
      if (error instanceof ApiResponseError) throw error;
      if (!(error instanceof TypeError) && !(error instanceof Error && error.name === 'TimeoutError')) throw error;
      failure = new ApiResponseError('网络连接暂时中断，无法读取服务响应');
      retryable = true;
    }
    if (!read || !retryable || attempt >= maxRetries) throw failure;
    await delay(400 * 2 ** attempt, init.signal);
  }
}
