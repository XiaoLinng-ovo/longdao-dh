export class VideoToolError extends Error {
  constructor(public readonly code: 'VIDEO_TOOL_TIMEOUT' | 'VIDEO_TOOL_UNAVAILABLE', public readonly tool: string) {
    super(code === 'VIDEO_TOOL_TIMEOUT' ? tool + ' 执行超时，请稍后重试' : tool + ' 无法启动，请检查媒体工具路径配置');
    this.name = 'VideoToolError';
  }
}

type Tools = { ffmpeg: string; ffprobe: string };
type Dependencies = {
  run(binary: string, args: string[], timeoutMs: number): Promise<string>;
  now?: () => number;
};

/** Share concurrent probes and cache only successful checks for the same configuration. */
export function createVideoEnvironmentVerifier({ run, now = Date.now }: Dependencies) {
  let healthy: { key: string; expiresAt: number } | undefined;
  const pending = new Map<string, Promise<void>>();
  return async (tools: Tools): Promise<void> => {
    const key = JSON.stringify(tools);
    if (healthy?.key === key && healthy.expiresAt > now()) return;
    const existing = pending.get(key);
    if (existing) return existing;
    const check = async (binary: string) => {
      try { await run(binary, ['-version'], 15_000); }
      catch (error) {
        if (!(error instanceof VideoToolError) || error.code !== 'VIDEO_TOOL_TIMEOUT') throw error;
        // A cold start or a busy host must not be treated as a missing installation.
        await run(binary, ['-version'], 30_000);
      }
    };
    const checking = (async () => {
      const results = await Promise.allSettled([check(tools.ffmpeg), check(tools.ffprobe)]);
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed) throw failed.reason;
      healthy = { key, expiresAt: now() + 5 * 60_000 };
    })();
    pending.set(key, checking);
    try { await checking; }
    finally { if (pending.get(key) === checking) pending.delete(key); }
  };
}
