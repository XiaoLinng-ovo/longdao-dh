export type VideoFrameConstraints = { firstFrame: Buffer; lastFrame: Buffer };

// The current gateway contract only verifies a single reference image.
// Do not infer endpoint-frame support from a model name or silently drop inputs.
export function videoFrameCapabilities() {
  return { firstLastFrames: false, status: 'unverified', reason: '严格首尾双帧协议尚未确认；单张尾帧参考接续不等于严格锁帧或无缝' } as const;
}

export function assertVideoFrameConstraints(constraints?: VideoFrameConstraints): void {
  if (constraints !== undefined) {
    throw new Error('当前视频接口未确认首尾帧协议，已停止提交；不会忽略首尾帧约束或自动降级为普通生成');
  }
}
