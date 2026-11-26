import { redactFailureText } from './task-failure-record.js';

export function privateRequestLog(request: { method?: string; url?: string }) {
  // Query strings can carry emails, invitation codes and presigned credentials.
  return { method: request.method, url: redactFailureText((request.url ?? '').split('?')[0]) };
}

export function privateErrorLog(error: { name?: string; message?: string; stack?: string; code?: unknown }) {
  return {
    type: redactFailureText(error.name ?? 'Error'),
    message: redactFailureText(error.message ?? 'Request failed'),
    stack: error.stack ? redactFailureText(error.stack) : '',
    code: typeof error.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : undefined,
  };
}
