export type OriginalTransitionMode = 'cut' | 'tail-reference';
export type OriginalContinuationBinding = {
  version: 'tail-reference-v1'; mode: 'tail-reference';
  predecessor: null | { shotIndex: number; assetId: string; videoSha256: string; tailFrameSha256: string };
};

// Missing mode on historical task snapshots always means ordinary cuts.
export function originalTransitionMode(value: unknown): OriginalTransitionMode {
  if (value === undefined || value === 'cut') return 'cut';
  if (value === 'tail-reference') return value;
  throw new Error('未知的视频接续模式，请重新确认视频配置');
}

export function continuationBinding(value: unknown): OriginalContinuationBinding {
  const binding = value as OriginalContinuationBinding | null;
  if (!binding || binding.version !== 'tail-reference-v1' || binding.mode !== 'tail-reference') throw new Error('尾帧接续断点缺失或版本不匹配');
  const p = binding.predecessor;
  if (p !== null && (!p || !Number.isSafeInteger(p.shotIndex) || p.shotIndex < 1 ||
    typeof p.assetId !== 'string' || !/^[a-f0-9-]{36}$/i.test(p.assetId) ||
    typeof p.videoSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(p.videoSha256) ||
    typeof p.tailFrameSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(p.tailFrameSha256))) throw new Error('尾帧接续依赖记录无效');
  return { version: binding.version, mode: binding.mode, predecessor: p === null ? null : {
    shotIndex: p.shotIndex, assetId: p.assetId, videoSha256: p.videoSha256, tailFrameSha256: p.tailFrameSha256,
  } };
}
