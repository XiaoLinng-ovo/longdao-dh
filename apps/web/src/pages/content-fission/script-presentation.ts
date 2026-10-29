export type LogicStep = { title: string; description: string; timeRange?: string };
export type ProductionTip = { category: string; title: string; detail: string };
export type ShotPresentation = { logicStage?: string; analysis?: string; subtitle?: string; camera?: string; transition?: string; soundEffect?: string };
export type SourceShot = ShotPresentation & { sourceStartSeconds: number; sourceEndSeconds: number; sellingPoint: string; visual?: string };
export type ScriptRow = ShotPresentation & {
  id: string; start?: number; end?: number; timeRange?: string; segmentIndex?: number;
  visual?: string; voiceover?: string; sellingPoint?: string; frame?: { timestampSeconds: number; url?: string };
};
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

export function normalizeLogicSteps(value: unknown): LogicStep[] {
  return Array.isArray(value) ? value.flatMap(item => record(item) && text(item.title) && text(item.description)
    ? [{ title: text(item.title), description: text(item.description), timeRange: text(item.timeRange) || undefined }] : []) : [];
}
export function normalizeProductionTips(value: unknown): ProductionTip[] {
  return Array.isArray(value) ? value.flatMap(item => record(item) && text(item.title) && text(item.detail)
    ? [{ category: text(item.category) || '拍摄与剪辑', title: text(item.title), detail: text(item.detail) }] : []) : [];
}
export function methodLogicSteps(method?: Record<string, unknown> | null): LogicStep[] {
  const labels = { hookPattern: '开头钩子', pacing: '内容节奏', demonstration: '产品演示', conversion: '转化引导' };
  return Object.entries(labels).flatMap(([key, title]) => text(method?.[key]) ? [{ title, description: text(method?.[key]) }] : []);
}
export function scriptTimestamp(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
}

// Preserve ASR boundaries and text; never attach a nearby, unrelated frame.
export function sourceScriptRows(segments: { start: number; end: number; text: string }[], matches: SourceShot[], frames: NonNullable<ScriptRow['frame']>[] = []): ScriptRow[] {
  const overlap = (start: number, end: number, shot: SourceShot) => Number.isFinite(start) && Number.isFinite(end) && start < shot.sourceEndSeconds && end > shot.sourceStartSeconds;
  const evidence = (start: number, end: number, shots: SourceShot[]) => {
    const combine = (key: keyof SourceShot) => [...new Set(shots.map(shot => text(shot[key])).filter(Boolean))].join('\n');
    return { visual: combine('visual'), sellingPoint: combine('sellingPoint'), logicStage: combine('logicStage'), analysis: combine('analysis'),
      camera: combine('camera'), transition: combine('transition'), soundEffect: combine('soundEffect'),
      frame: frames.find(frame => frame.url && frame.timestampSeconds >= start && frame.timestampSeconds < end) };
  };
  const rows: ScriptRow[] = segments.map((segment, segmentIndex) => ({ id: `segment-${segmentIndex}`, start: segment.start, end: segment.end, segmentIndex, voiceover: segment.text,
    ...evidence(segment.start, segment.end, matches.filter(shot => overlap(segment.start, segment.end, shot))) }));
  matches.forEach((shot, index) => {
    if (!segments.some(segment => overlap(segment.start, segment.end, shot))) rows.push({ id: `shot-${index}`, start: shot.sourceStartSeconds, end: shot.sourceEndSeconds,
      ...evidence(shot.sourceStartSeconds, shot.sourceEndSeconds, [shot]) });
  });
  return rows.sort((a, b) => (Number.isFinite(a.start) ? a.start! : Infinity) - (Number.isFinite(b.start) ? b.start! : Infinity));
}
