/** Poll task state during cooperative local media work, without overlapping progress writes. */
export async function withMediaTaskProgress<T>(
  onProgress: (() => Promise<void>) | undefined,
  operation: (signal?: AbortSignal) => Promise<T>,
): Promise<T> {
  if (!onProgress) return operation();
  await onProgress();
  const controller = new AbortController();
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  const schedule = () => {
    timer = setTimeout(() => {
      pending = (async () => {
        try { await onProgress(); }
        catch (error) { controller.abort(error); }
        if (active && !controller.signal.aborted) schedule();
      })();
    }, 1000);
  };
  schedule();
  try {
    return await operation(controller.signal);
  } finally {
    active = false;
    clearTimeout(timer);
    // Wait for an in-flight check before advancing the stage or returning a result.
    await pending;
    controller.signal.throwIfAborted();
  }
}
