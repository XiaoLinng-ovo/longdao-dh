export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type HttpQuery = Record<string, string | number | boolean | null | undefined>;

export interface HttpRequestOptions extends Omit<RequestInit, 'method' | 'body'> {
  method?: HttpMethod;
  body?: unknown;
  query?: HttpQuery;
  requestId?: string;
  idempotencyKey?: string;
  headers?: HeadersInit;
}

interface EnvelopeShape<T> {
  data?: T;
  error?: { code?: string; message?: string; details?: unknown } | null;
  requestId?: string;
}

export interface NormalizedApiError {
  status: number;
  code: string;
  message: string;
  requestId?: string;
  details?: unknown;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;
  readonly details?: unknown;

  constructor(error: NormalizedApiError) {
    super(error.message);
    this.name = 'ApiRequestError';
    this.status = error.status;
    this.code = error.code;
    this.requestId = error.requestId;
    this.details = error.details;
  }
}

export interface HttpClient {
  request<T>(path: string, options?: HttpRequestOptions): Promise<T>;
}

export interface HttpClientConfig {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  requestIdFactory?: () => string;
}

const statusCodes: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'VALIDATION_FAILED',
  429: 'TOO_MANY_REQUESTS',
  500: 'INTERNAL_ERROR',
  502: 'BAD_GATEWAY',
  503: 'SERVICE_UNAVAILABLE',
};

function defaultRequestIdFactory(): string {
  const cryptoImpl = globalThis.crypto;
  return typeof cryptoImpl?.randomUUID === 'function'
    ? cryptoImpl.randomUUID()
    : `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function toQueryString(query: HttpQuery): string {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    params.set(key, String(value));
  });
  const serialized = params.toString();
  return serialized ? `?${serialized}` : '';
}

function jsonBody(value: unknown): unknown {
  return typeof value === 'string' ? value : JSON.stringify(value ?? {});
}

function normalizeMessage(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim()) return value;
  if (value && typeof value === 'object' && 'message' in value && typeof (value as { message?: unknown }).message === 'string') {
    return (value as { message: string }).message;
  }
  return fallback;
}

function normalizeError(payload: unknown, status: number, statusText: string, requestId?: string): NormalizedApiError {
  const fallbackCode = statusCodes[status] ?? 'REQUEST_FAILED';
  const fallbackMessage = statusText || 'API request failed';

  if (payload && typeof payload === 'object') {
    const envelope = payload as EnvelopeShape<unknown>;
    if (envelope.error) {
      return {
        status,
        code: envelope.error.code || fallbackCode,
        message: normalizeMessage(envelope.error.message, fallbackMessage),
        requestId: requestId || envelope.requestId,
        details: envelope.error.details,
      };
    }

    if ('message' in payload || 'code' in payload) {
      return {
        status,
        code: normalizeMessage((payload as { code?: unknown }).code, fallbackCode),
        message: normalizeMessage((payload as { message?: unknown }).message, fallbackMessage),
        requestId,
        details: (payload as { details?: unknown }).details,
      };
    }
  }

  return { status, code: fallbackCode, message: normalizeMessage(payload, fallbackMessage), requestId };
}

export function createHttpClient(config: HttpClientConfig = {}): HttpClient {
  const root = (config.baseUrl ?? '').replace(/\/$/, '');
  const fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const requestIdFactory = config.requestIdFactory ?? defaultRequestIdFactory;

  return {
    async request<T>(path: string, options: HttpRequestOptions = {}): Promise<T> {
      const requestId = options.requestId || requestIdFactory();
      const method = options.method ?? 'GET';
      const query = toQueryString(options.query ?? {});
      const effectiveUrl = `${root}${path}${query}`;
      const headers = new Headers(options.headers);

      if (!headers.has('Content-Type') && options.body !== undefined) {
        headers.set('Content-Type', 'application/json');
      }

      if (!headers.has('x-request-id')) {
        headers.set('x-request-id', requestId);
      }

      if (options.idempotencyKey && !headers.has('Idempotency-Key')) {
        headers.set('Idempotency-Key', options.idempotencyKey);
      }

      let response: Response;
      try {
        response = await fetchImpl(effectiveUrl, {
          ...options,
          method,
          headers,
          credentials: 'include',
          body: options.body === undefined ? undefined : (jsonBody(options.body) as BodyInit),
        });
      } catch (cause) {
        throw new ApiRequestError({
          status: 0,
          code: 'NETWORK_ERROR',
          message: 'Unable to reach API server',
          requestId,
          details: cause,
        });
      }

      const responseRequestId = response.headers.get('x-request-id') || response.headers.get('x-longdao-request-id') || requestId;
      const text = await response.text();
      let payload: unknown = null;

      if (text) {
        try {
          payload = JSON.parse(text);
        } catch (cause) {
          if (response.ok) {
            throw new ApiRequestError({
              status: response.status,
              code: 'INVALID_JSON',
              message: `API returned invalid JSON (${response.status})`,
              requestId: responseRequestId,
              details: cause,
            });
          }
          throw new ApiRequestError({
            status: response.status,
            code: statusCodes[response.status] ?? 'REQUEST_FAILED',
            message: text || response.statusText || 'API request failed',
            requestId: responseRequestId,
          });
        }
      }

      if (!response.ok) {
        throw new ApiRequestError(normalizeError(payload, response.status, response.statusText, responseRequestId));
      }

      if (payload && typeof payload === 'object') {
        const envelope = payload as EnvelopeShape<T>;
        if ('data' in envelope || 'error' in envelope || 'requestId' in envelope) {
          if (envelope.error) {
            throw new ApiRequestError(normalizeError(envelope, response.status, response.statusText, responseRequestId));
          }
          return envelope.data as T;
        }
      }

      return payload as T;
    },
  };
}
