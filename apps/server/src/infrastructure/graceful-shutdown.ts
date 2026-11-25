export function createGracefulShutdown(drain: () => Promise<unknown>, close: () => Promise<unknown>) {
  let pending: Promise<void> | undefined;
  return () => pending ??= (async () => {
    await drain();
    await close();
  })();
}
