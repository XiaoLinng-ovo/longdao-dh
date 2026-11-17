const guards = new Set<() => Promise<void>>();

export function registerWorkflowLeaveGuard(guard: () => Promise<void>) {
  guards.add(guard);
  return () => { guards.delete(guard); };
}

export async function prepareWorkflowLeave() {
  for (const guard of guards) await guard();
}
