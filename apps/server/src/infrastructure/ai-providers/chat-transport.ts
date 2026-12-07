import { Agent } from 'undici';
import { withRequestDeadline } from '../request-deadline.js';

// The request deadline owns both headers and body. Undici's independent 300s
// timers would otherwise terminate long non-streaming generations prematurely.
const chatDispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

export function withChatRequestDeadline<T>(timeoutMs: number, request: (signal: AbortSignal, transport: RequestInit) => Promise<T>) {
  const transport: RequestInit & { dispatcher: Agent } = { dispatcher: chatDispatcher };
  return withRequestDeadline(timeoutMs, signal => request(signal, transport));
}
