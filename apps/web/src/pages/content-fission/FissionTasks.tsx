import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useState, type ReactNode } from 'react';
import { Clapperboard, RefreshCw } from 'lucide-react';
import { Card } from '../../components/ui';
import { GenerationStatus } from '../../components/GenerationStatus';
import { FissionCountInput } from './FissionCountInput';
import { FissionScriptTable, LogicBreakdown, ProductionTips } from './FissionScriptTable';
import type { LogicStep, ProductionTip, ScriptRow, ShotPresentation } from './script-presentation';

export type StoryboardShot = ShotPresentation & {
  index?: number;
  durationSeconds?: number;
  videoPrompt?: string;
  factIds?: number[];
  timeRange?: string;
  visual?: string;
  subtitle?: string;
  voiceover?: string;
  camera?: string;
  transition?: string;
  sourceStartSeconds?: number;
  sourceEndSeconds?: number;
  sellingPoint?: string;
};

export type StoryboardDetail = {
  logicSteps?: LogicStep[];
  productionTips?: ProductionTip[];
  performanceDirection?: string;
  variants?: StoryboardDetail[];
  title?: string;
  creativeConcept?: string;
  adaptationNotes?: string;
  durationSeconds?: number;
  shots?: StoryboardShot[];
  musicSuggestion?: string;
  publishCopy?: string;
};

type Props = {
  storyboard: boolean;
  operatorMode?:boolean;
  onEditingChange?:(editing:boolean)=>void;
  activity?: ReactNode;
  aiOriginal?: boolean;
  disabled?: boolean;
  storyboardDisabledReason?: string;
  storyboardLoading?: boolean;
  error?: string;
  storyboardDetail?: StoryboardDetail | null;
  targetCount?: number;
  maxCount?: number;
  onCountChange?: (value: number) => void;
  onStoryboard: () => void;
  onBlocked?: (message: string) => void;
  onStoryboardSave?: (detail: StoryboardDetail) => void;
  onStoryboardConfirm?: () => void;
  storyboardConfirmed?: boolean;
};

export function FissionTasks({ storyboard, operatorMode=false, onEditingChange, activity, aiOriginal = false, disabled = false, storyboardDisabledReason = '', storyboardLoading = false, error = '', storyboardDetail: storyboardBundle = null, targetCount = 1, maxCount, onCountChange, onStoryboard, onBlocked, onStoryboardSave, onStoryboardConfirm, storyboardConfirmed = false }: Props) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draftDetail, setDraftDetail] = useState<StoryboardDetail | null>(storyboardBundle);
  const variants = storyboardBundle?.variants ?? (storyboardBundle ? [storyboardBundle] : []);
  const storyboardDetail = variants[Math.min(activeIndex, variants.length - 1)];
  useEffect(() => { if (!editing) setDraftDetail(storyboardDetail??null); }, [storyboardDetail, editing]);
  useEffect(()=>{onEditingChange?.(editing);},[editing,onEditingChange]);
  const missingCount = Math.max(0, targetCount - variants.length);
  const storyboardBusy = storyboardLoading;
  const shots = storyboardDetail?.shots ?? [];
  let elapsed = 0;
  const rows: ScriptRow[] = shots.map((shot, index) => {
    const start = elapsed;
    const duration = typeof shot.durationSeconds === 'number' && Number.isFinite(shot.durationSeconds) && shot.durationSeconds > 0 ? shot.durationSeconds : undefined;
    if (duration !== undefined) elapsed += duration;
    return { ...shot, id: String(index), start: duration !== undefined ? start : undefined, end: duration !== undefined ? elapsed : undefined,
      timeRange: shot.timeRange || (typeof shot.sourceStartSeconds === 'number' && typeof shot.sourceEndSeconds === 'number' ? `原片 ${shot.sourceStartSeconds.toFixed(1)}-${shot.sourceEndSeconds.toFixed(1)} 秒` : undefined) };
  });
  const updateDraft = (patch: Partial<StoryboardDetail>) => setDraftDetail(current => current ? { ...current, ...patch } : current);
  const updateDraftShot = (index: number, patch: Partial<StoryboardShot>) => setDraftDetail(current => current ? { ...current, shots: (current.shots ?? []).map((shot, shotIndex) => shotIndex === index ? { ...shot, ...patch } : shot) } : current);
  return <>
    <Card title={operatorMode?'仿写创作成果':'AI 分镜脚本'}  className="mt generation-stage">
      {activity ?? <OperationProgress active={storyboardLoading} title="正在生成 AI 分镜脚本" />}
      <div className="task-panel" data-run-state={storyboardBusy ? 'running' : storyboard ? 'succeeded' : 'idle'}>
        <div className="storyboard-toolbar">
          {!activity && <GenerationStatus status={storyboardBusy ? 'running' : storyboard ? 'succeeded' : 'idle'}>
            {storyboardBusy ? '生成中…' : storyboard ? `已生成 ${variants.length || 1} 版 · 目标 ${targetCount} 版` : '待生成'}
          </GenerationStatus>}
          {aiOriginal && onCountChange && <label className="storyboard-count">
            <span>裂变数量</span>
            <FissionCountInput max={maxCount} value={targetCount} disabled={disabled || storyboardBusy} onChange={onCountChange} testId="content.storyboard.count" />
            <span>版</span>
          </label>}
        </div>
        {variants.length > 1 && <div className="storyboard-tabs" role="tablist" aria-label="分镜脚本版本">
          {variants.map((_, index) => <button key={index} disabled={editing} type="button" role="tab" aria-selected={index === Math.min(activeIndex, variants.length - 1)} aria-controls="fission-storyboard-panel" className="btn outline small" onClick={() => setActiveIndex(index)}>脚本 {index + 1}</button>)}
        </div>}
        {storyboard && storyboardDetail ? (
          <div id="fission-storyboard-panel" className="storyboard-detail" data-testid="content.storyboard.detail" role={variants.length > 1 ? 'tabpanel' : undefined}>
            <p className="storyboard-headline">
              {storyboardDetail.title ?? '商品专属分镜脚本'}
              {storyboardDetail.durationSeconds ? ` · ${storyboardDetail.durationSeconds}s` : ''}
            </p>
            {storyboardDetail.creativeConcept && <p><b>新创意：</b>{storyboardDetail.creativeConcept}</p>}
            {!operatorMode&&storyboardDetail.adaptationNotes && <p><b>改编说明：</b>{storyboardDetail.adaptationNotes}</p>}
            {storyboardDetail.performanceDirection && <p><b>配音情绪：</b>{storyboardDetail.performanceDirection}</p>}
            {!operatorMode&&!!storyboardDetail.logicSteps?.length && <LogicBreakdown title="仿写脚本逻辑拆解" steps={storyboardDetail.logicSteps} />}
            {operatorMode&&<section className="creative-voiceover" aria-label="完整新口播"><h4>完整新口播</h4><p>{shots.map(s=>s.voiceover).filter(Boolean).join('\n')}</p></section>}
            <FissionScriptTable rows={rows} showAnalysis={!operatorMode} testId="content.storyboard.table" renderExtra={row => {
              const shot = shots[Number(row.id)];
              return !operatorMode&&shot.videoPrompt ? <details><summary>生成提示词 · 商品事实 {shot.factIds?.join('、')}</summary><p>{shot.videoPrompt}</p></details> : null;
            }} />
            {storyboardDetail.musicSuggestion ? <small>背景音乐：{storyboardDetail.musicSuggestion}</small> : null}
            {storyboardDetail.publishCopy ? <small>发布文案：{storyboardDetail.publishCopy}</small> : null}
            <ProductionTips tips={storyboardDetail.productionTips ?? []} />
            {editing && draftDetail && <div className="storyboard-edit-panel" data-testid="content.storyboard.edit-panel">
              <label>脚本标题<input value={draftDetail.title ?? ''} onChange={e => updateDraft({ title: e.target.value })} /></label>
              <label>新创意<textarea value={draftDetail.creativeConcept ?? ''} onChange={e => updateDraft({ creativeConcept: e.target.value })} /></label>
              {!operatorMode&&<label>改编说明<textarea value={draftDetail.adaptationNotes ?? ''} onChange={e => updateDraft({ adaptationNotes: e.target.value })} /></label>}
              {(draftDetail.shots ?? []).map((shot, index) => <fieldset key={index}><legend>镜头 {index + 1}</legend>
                {!operatorMode&&<label>镜头分析<textarea value={shot.analysis ?? ''} onChange={e => updateDraftShot(index, { analysis: e.target.value })} /></label>}
                <label>画面<textarea value={shot.visual ?? ''} onChange={e => updateDraftShot(index, { visual: e.target.value })} /></label>
                <label>口播<textarea value={shot.voiceover ?? ''} onChange={e => updateDraftShot(index, { voiceover: e.target.value })} /></label>
                <label>字幕/花字<textarea value={shot.subtitle ?? ''} onChange={e => updateDraftShot(index, { subtitle: e.target.value })} /></label>
                <label>运镜<textarea value={shot.camera ?? ''} onChange={e => updateDraftShot(index, { camera: e.target.value })} /></label>
                <label>转场<textarea value={shot.transition ?? ''} onChange={e => updateDraftShot(index, { transition: e.target.value })} /></label>
                <label>音效<textarea value={shot.soundEffect ?? ''} onChange={e => updateDraftShot(index, { soundEffect: e.target.value })} /></label>
              </fieldset>)}
            </div>}
          </div>
        ) : null}
        {storyboard && storyboardDetail && (onStoryboardSave || onStoryboardConfirm) && <div className="storyboard-actions">
          {onStoryboardSave && (editing ? <><button type="button" className="btn outline" disabled={storyboardBusy || disabled} onClick={() => { setEditing(false); setDraftDetail(storyboardDetail); }}>取消编辑</button><button type="button" className="btn primary" disabled={storyboardBusy || disabled} onClick={() => { const edited=draftDetail??storyboardDetail;onStoryboardSave(storyboardBundle?.variants?{...storyboardBundle,variants:variants.map((v,i)=>i===Math.min(activeIndex,variants.length-1)?edited:v)}:edited);setEditing(false); }}>保存脚本修改</button></> : <button type="button" className="btn outline" disabled={storyboardBusy || disabled} onClick={() => setEditing(true)}>编辑脚本</button>)}
          {onStoryboardConfirm && <button type="button" className="btn primary" disabled={editing || storyboardBusy || disabled || storyboardConfirmed} onClick={onStoryboardConfirm}>{storyboardConfirmed ? '该条分镜已确认' : '确认并保存分镜'}</button>}
        </div>}
        <button className="btn outline" disabled={disabled || storyboardBusy} onClick={() => {
          if (storyboardDisabledReason) {
            onBlocked?.(storyboardDisabledReason);
            return;
          }
          onStoryboard();
        }} data-testid="content.storyboard.generate">
          {storyboard ? <RefreshCw size={16} aria-hidden="true" /> : <Clapperboard size={16} aria-hidden="true" />}
          {storyboardBusy ? '生成中…' : storyboard && missingCount > 0 ? `补齐分镜脚本（还差 ${missingCount} 版）` : storyboard ? `重新生成 ${targetCount} 版分镜脚本` : `生成 ${targetCount} 版 AI 分镜脚本`}
        </button>
      </div>
      {error ? <div className="form-error" role="alert">{error}</div> : null}
    </Card>
  </>;
}
