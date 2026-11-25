import { useFailureState } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useRef, useState } from 'react';
import { ScanText, Trash2 } from 'lucide-react';
import { FissionScriptTable } from './FissionScriptTable';
import { sourceScriptRows, type SourceShot } from './script-presentation';
import type { AnalysisFramePreview } from './FissionAnalysis';
import { fissionPipelineApi, type TranscriptReview, type TranscriptSegment } from '../../services/fission-pipeline-api';
import './transcript-review.css';

export function TranscriptReviewPanel({ taskId, review, sourceUrl, busy, onConfirmed, onDirtyChange, matches = [], frames = [] }: {
  taskId: string; review: TranscriptReview; sourceUrl?: string; busy: boolean;
  onConfirmed(value: TranscriptReview): void; onDirtyChange(value: boolean): void;
  matches?: SourceShot[]; frames?: AnalysisFramePreview[];
}) {
  const [segments, setSegments] = useState(() => review.transcript.segments.map(segment => ({ ...segment })));
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [proofreadReview, setProofreadReview] = useState<TranscriptReview | null>(null);
  const active = proofreadReview ?? review;
  const [editing, setEditing] = useState(false);
  const [error, setError] = useFailureState('转录核查', true);
  const player = useRef<HTMLVideoElement>(null);
  const preview = useRef<HTMLDetailsElement>(null);
  const disabled = busy || saving || checking || !active.canEdit;
  const dirty = JSON.stringify(segments) !== JSON.stringify(active.transcript.segments);
  const valid = segments.length > 0 && segments.length <= 500 && segments.every((s, i) => s.text.trim() && s.text.length <= 2000 &&
    Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start && s.end <= review.duration && (!i || s.start >= segments[i - 1].end - 0.1));
  function update(next: TranscriptSegment[]) { setSegments(next); onDirtyChange(JSON.stringify(next) !== JSON.stringify(active.transcript.segments)); setError(''); }
  function cancel() { update(active.transcript.segments.map(segment => ({ ...segment }))); setEditing(false); }
  async function check() {
    setChecking(true); setError('');
    try {
      const result = await fissionPipelineApi.proofread(taskId, { analysisVersionId: active.analysisVersionId, expectedProofreadRevision: active.proofreadRevision ?? null });
      setProofreadReview(result); setSegments(result.transcript.segments.map(s => ({ ...s })));
      setEditing(false); onDirtyChange(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '文字核查失败'); }
    finally { setChecking(false); }
  }
  function seek(seconds: number) {
    if (preview.current) preview.current.open = true;
    if (player.current && Number.isFinite(seconds)) player.current.currentTime = seconds;
  }
  async function confirm() {
    setSaving(true); setError('');
    try {
      const result = await fissionPipelineApi.transcript(taskId, { analysisVersionId: active.analysisVersionId, expectedRevision: active.revision, ...(active.proofreadRevision !== undefined ? { expectedProofreadRevision: active.proofreadRevision } : {}), segments });
      onConfirmed(result); onDirtyChange(false); setEditing(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '确认失败'); }
    finally { setSaving(false); }
  }
  return <section className="transcript-review" aria-label="语音转文字核查">
    <div className="transcript-review-heading">
      <div className="transcript-review-title"><h3>语音转文字核查</h3><span>{segments.length} 条</span><span role="status">{checking ? '正在核查品牌、错字与语句' : saving ? '保存中' : dirty ? '有未确认修改' : active.confirmed ? '已确认' : '待确认'}</span></div>
      <div className="transcript-review-actions">
        <button type="button" className="btn outline small" disabled={disabled || active.confirmed || dirty} onClick={() => void check()}><ScanText size={15} aria-hidden="true" />{checking ? '核查中…' : 'AI 核查'}</button>
        {editing ? <button type="button" className="btn outline small" disabled={busy || saving || checking} onClick={cancel}>取消修改</button> :
          <button type="button" className="btn outline small" disabled={disabled} onClick={() => setEditing(true)}>编辑修改</button>}
        <button type="button" className="btn primary small" disabled={disabled || !valid || (active.confirmed && !dirty)} onClick={() => void confirm()}>{saving ? '正在确认…' : '确认文字并保存'}</button>
      </div>
    </div>
    <OperationProgress active={checking || saving} title={checking ? '正在核查品牌、错字与语句' : '正在确认并保存口播文字'} />
    {active.proofread && <details className="transcript-proofread-report">
      <summary>{active.proofread.status === 'completed' ? 'AI 核查完成' : 'AI 核查未完成'} · {active.proofread.corrections.length} 处修正 · {active.proofread.issues.length} 项待核实</summary>
      <div className="transcript-proofread-content">
        {active.proofread.warning && <p role="status">{active.proofread.warning}</p>}
        <p>{active.proofread.references.status === 'verified' ? '已获取联网核查来源' : '实时信息未核实'}</p>
        {active.proofread.corrections.map((item, index) => <div key={`correction-${index}`} className="transcript-proofread-item"><strong>第 {item.index + 1} 段</strong><del>{item.original}</del><span>{item.corrected}</span><span>{item.reason}</span></div>)}
        {active.proofread.issues.map((item, index) => <p key={`issue-${index}`}>第 {item.index + 1} 段：{item.message}</p>)}
        {active.proofread.references.items.filter(item => /^https?:\/\//i.test(item.url)).map(item => <a key={item.url} href={item.url} target="_blank" rel="noreferrer">{item.title}</a>)}
      </div>
    </details>}
    {review.asrError && <p className="form-error">语音识别：{review.asrError}</p>}
    {sourceUrl && <details ref={preview} className="transcript-review-preview"><summary>核查原视频</summary><video ref={player} controls preload="none" src={sourceUrl} aria-label="核查参考原视频" className="transcript-review-video" /></details>}
    {editing && <div className="transcript-review-actions transcript-review-tools">
      <button type="button" className="btn outline small" disabled={disabled || !review.asrTranscript} onClick={() => update(review.asrTranscript!.segments.map(s => ({ ...s })))}>采用语音草稿</button>
      <button type="button" className="btn outline small" disabled={disabled || segments.length >= 500 || (segments.at(-1)?.end ?? 0) >= review.duration} onClick={() => { const start = segments.at(-1)?.end ?? 0; update([...segments, { start, end: Math.min(review.duration, start + 1), text: '' }]); }}>添加分段</button>
    </div>}
    <div data-testid="content.shot.matches"><FissionScriptTable original testId="content.transcript.review" rows={sourceScriptRows(segments, matches, frames)} renderTiming={row => {
      const index = row.segmentIndex;
      if (index === undefined) return <time>{timestamp(row.start!)} - {timestamp(row.end!)}</time>;
      const segment = segments[index];
      return editing ? <div className="transcript-review-timing">
        <input aria-label={`开始（秒） ${index + 1}`} title="开始（秒）" type="number" min={0} max={review.duration} step="0.01" value={Number.isFinite(segment.start) ? segment.start : ''} disabled={disabled} onChange={e => update(segments.map((s, i) => i === index ? { ...s, start: e.target.valueAsNumber } : s))} />
        <span aria-hidden="true">-</span>
        <input aria-label={`结束（秒） ${index + 1}`} title="结束（秒）" type="number" min={0} max={review.duration} step="0.01" value={Number.isFinite(segment.end) ? segment.end : ''} disabled={disabled} onChange={e => update(segments.map((s, i) => i === index ? { ...s, end: e.target.valueAsNumber } : s))} />
      </div> : sourceUrl ? <button type="button" className="transcript-review-time" title="定位原片" aria-label={`定位原片 ${index + 1}`} onClick={() => seek(segment.start)}>{timestamp(segment.start)} - {timestamp(segment.end)}</button> : <time>{timestamp(segment.start)} - {timestamp(segment.end)}</time>;
    }} renderVoiceover={row => {
      const index = row.segmentIndex;
      if (index === undefined) return <span className="fission-script-empty">该时段无已确认转录</span>;
      const segment = segments[index];
      return editing ? <>
        <textarea aria-label={`核查文字 ${index + 1}`} rows={3} maxLength={2000} disabled={disabled} value={segment.text} onChange={e => update(segments.map((s, i) => i === index ? { ...s, text: e.target.value } : s))} />
        <button type="button" className="transcript-review-remove" aria-label={`删除分段 ${index + 1}`} title="删除分段" disabled={disabled || segments.length === 1} onClick={() => update(segments.filter((_, i) => i !== index))}><Trash2 size={15} aria-hidden="true" /></button>
      </> : <span className={`transcript-review-text${active.proofread?.corrections.some(item => item.index === index) ? ' is-corrected' : ''}`} title={active.proofread?.corrections.filter(item => item.index === index).map(item => item.reason).join('；')}>{segment.text}</span>;
    }} /></div>
    {!valid && <p role="alert" className="form-error">文字不能为空；时间须按顺序排列且不超过原片时长。</p>}
    {error && <p role="alert" className="form-error">{error}</p>}
  </section>;
}

function timestamp(seconds: number) {
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
}
