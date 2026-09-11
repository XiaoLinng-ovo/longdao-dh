export type OperationLogEntry = { action: string; detail?: string; at: string };

export const OPERATION_LOG_KEY = 'longdao.operation-log.v1';

/** Lightweight audit trail for local maintenance and demo support. */
export function logOperation(action: string, detail?: string): void {
  const entry: OperationLogEntry = { action, detail, at: new Date().toISOString() };
  try {
    const raw = window.localStorage.getItem(OPERATION_LOG_KEY);
    const previous = raw ? JSON.parse(raw) : [];
    const entries = Array.isArray(previous) ? previous.filter(isOperationLogEntry).slice(-199) : [];
    window.localStorage.setItem(OPERATION_LOG_KEY, JSON.stringify([...entries, entry]));
  } catch {
    // Logging must never block a workflow action when storage is unavailable.
  }
  if (import.meta.env.DEV) console.info('[longdao-operation]', entry);
}

function isOperationLogEntry(value: unknown): value is OperationLogEntry {
  return typeof value === 'object' && value !== null
    && typeof (value as OperationLogEntry).action === 'string'
    && typeof (value as OperationLogEntry).at === 'string';
}
