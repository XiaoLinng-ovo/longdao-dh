import { AsyncLocalStorage } from 'node:async_hooks';

const access = new AsyncLocalStorage<() => Promise<void>>();

// Keep nested provider calls tied to the worker's current actor without sharing mutable globals.
export function withTaskAccess<T>(guard: () => Promise<void>, action: () => T): T {
  return access.run(guard, action);
}

export async function assertCurrentTaskAccess() {
  await access.getStore()?.();
}
