import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Clapperboard, RefreshCw, Save } from 'lucide-react';
import { countStoryboardText, validateStoryboardText, type StoryboardIssue, type StoryboardSaveResult, type StoryboardValidation } from '../../services/storyboard-validation';
import { storyboardSaveError } from '../../services/storyboard-save-error';
import { Card } from '../../components/ui';
import { GenerationStatus } from '../../components/GenerationStatus';
import { FissionCountInput } from './FissionCountInput';
import { DirectorShotEditor } from './DirectorShotEditor';
import { StoryBeatEditor, type EditableStoryTimeline } from './StoryBeatEditor';
import { ContinuityStateEditor, type EditableContinuityContract } from './ContinuityStateEditor';
import { compileEditedStoryboard, compileEditableDraft, canProjectDirectorPlan, type EditableDirectorPlan } from './director-shot-editor';
import { FissionScriptTable, LogicBreakdown, ProductionTips } from './FissionScriptTable';
import type { LogicStep, ProductionTip, ScriptRow, ShotPresentation } from './script-presentation';

export type StoryboardShot = ShotPresentation & {
  shotPlan?:EditableDirectorPlan;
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

export type ReferenceAdaptationDetail = Record<string, unknown> & {
  version: number;
  evidence: Record<string, unknown> & { status: string; limitations: string[] };
  mechanisms: { id: string; function: string }[];
  selected: Record<string, unknown> & { angle: string; whyItFitsProduct: string; mappings: { mechanismId: string; decision: string; reason: string; expression: string }[] };
  review?: { checks: { dimension: string; passed: boolean; reason: string }[] };
};
export type StoryboardDetail = {
  uncompiledMetadata?:Record<string,unknown>;
  draftFirstVersion?:number;
  comprehensiveBrief?:{ version:1; fingerprint:string; prompt:string; advisoryNotes:string[] };
  referenceAdaptation?: ReferenceAdaptationDetail;
  storyTimeline?: EditableStoryTimeline;
  continuityContracts?: EditableContinuityContract[];
  claimWarnings?:string[];
  adaptation?:Record<string,unknown>;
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
  onDirtyChange?:(dirty:boolean)=>void;
  onNotify?:(message:string)=>void;
  validation?:StoryboardValidation;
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
  onStoryboardSave?: (detail: StoryboardDetail) => void | StoryboardSaveResult | Promise<void | StoryboardSaveResult>;
  onStoryboardConfirm?: () => void;
  storyboardConfirmed?: boolean;
  storyboardWarnings?:Array<{variantIndex:number;message:string}>;
  confirmationDisabledReason?: string;
  storyboardConfirming?: boolean;
  confirmationError?: string;
};

export function FissionTasks({ storyboard, operatorMode=false, onEditingChange, onDirtyChange, onNotify, validation, activity, aiOriginal = false, disabled = false, storyboardDisabledReason = '', storyboardLoading = false, error = '', storyboardDetail: storyboardBundle = null, targetCount = 1, maxCount, onCountChange, onStoryboard, onBlocked, onStoryboardSave, onStoryboardConfirm, storyboardConfirmed = false, storyboardWarnings, confirmationDisabledReason = '', storyboardConfirming = false, confirmationError = '' }: Props) {
  const [activeIndex, setActiveIndex] = useState(0);
  const panelId = useId();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [saveError, setSaveError] = useState('');
  const [saveStatus, setSaveStatus] = useState('');
  const [savedSnapshot, setSavedSnapshot] = useState<string>();
  const focusTarget = useRef<string | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const [draftDetail, setDraftDetail] = useState<StoryboardDetail | null>(storyboardBundle);
  const variants = storyboardBundle?.variants ?? (storyboardBundle ? [storyboardBundle] : []);
  const storyboardDetail = variants[Math.min(activeIndex, variants.length - 1)];
  const currentIndex = Math.max(0, Math.min(activeIndex, variants.length - 1));
  const claimReminders = storyboardWarnings !== undefined ? storyboardWarnings.filter(warning=>warning.variantIndex===currentIndex).map(warning=>warning.message) : storyboardDetail?.claimWarnings??[];
  const editedBundle = editing && draftDetail ? storyboardBundle?.variants ? { ...storyboardBundle, variants: variants.map((value, index) => index === currentIndex ? draftDetail : value) } : draftDetail : storyboardBundle;
  const snapshot = JSON.stringify(editedBundle);
  const dirty = editing && savedSnapshot !== snapshot;
  const issues = validateStoryboardText(editedBundle, validation);
  const draftFirst=storyboardBundle?.draftFirstVersion===1;
  const confirmationReason = !draftFirst&&issues.length ? `${issues.length} 处内容待调整` : confirmationDisabledReason;
  useEffect(() => { if (!editing) setDraftDetail(storyboardDetail??null); }, [storyboardDetail, editing]);
  useEffect(()=>{onEditingChange?.(editing);},[editing,onEditingChange]);
  useEffect(()=>{onDirtyChange?.(dirty||saving);},[dirty,saving,onDirtyChange]);
  useEffect(()=>{
    if (!editing || !focusTarget.current) return;
    const field = editorRef.current?.querySelector<HTMLTextAreaElement>(`[data-issue-field="${focusTarget.current}"]`);
    field?.focus();field?.scrollIntoView?.({block:'center'});focusTarget.current=null;
  },[editing,activeIndex]);
  const missingCount = Math.max(0, targetCount - variants.length);
  const storyboardBusy = storyboardLoading || storyboardConfirming;
  const shots = storyboardDetail?.shots ?? [];
  let elapsed = 0;
  const rows: ScriptRow[] = shots.map((shot, index) => {
    const start = elapsed;
    const duration = typeof shot.durationSeconds === 'number' && Number.isFinite(shot.durationSeconds) && shot.durationSeconds > 0 ? shot.durationSeconds : undefined;
    if (duration !== undefined) elapsed += duration;
    return { ...shot, id: String(index), start: duration !== undefined ? start : undefined, end: duration !== undefined ? elapsed : undefined,
      timeRange: shot.timeRange || (typeof shot.sourceStartSeconds === 'number' && typeof shot.sourceEndSeconds === 'number' ? `原片 ${shot.sourceStartSeconds.toFixed(1)}-${shot.sourceEndSeconds.toFixed(1)} 秒` : undefined) };
  });
  const updateDraft = (patch: Partial<StoryboardDetail>) => { setSaveStatus('');setDraftDetail(current => current ? { ...current, ...patch } : current); };
  const updateDraftShot = (index: number, patch: Partial<StoryboardShot>) => { setSaveStatus('');setDraftDetail(current => current ? { ...current, shots: (current.shots ?? []).map((shot, shotIndex) => shotIndex === index ? { ...shot, ...patch, ...(shot.shotPlan ? {shotPlan:patch.shotPlan??{...shot.shotPlan,...(patch.voiceover!==undefined?{voiceover:patch.voiceover}:{}),...(patch.subtitle!==undefined?{editPlan:{...shot.shotPlan.editPlan,caption:patch.subtitle}}:{})}} : patch.visual!==undefined?{videoPrompt:patch.visual}:{}) } : shot) } : current); };
  const saveDraft = async () => {
    if (!onStoryboardSave || !editedBundle || savingRef.current) return;
    savingRef.current=true;setSaving(true);setSaveError('');setSaveStatus('');
    try {
      const result=await onStoryboardSave(draftFirst?compileEditableDraft(editedBundle):compileEditedStoryboard(editedBundle));
      const remaining=result?.validation?.issues??issues;
      const needsAdjustment=(!draftFirst&&remaining.length>0)||Boolean(result?.readiness);
      setSavedSnapshot(snapshot);
      setSaveStatus(needsAdjustment?'已保存 · 待调整':'已保存 · 待确认');
      onNotify?.(remaining.length?`草稿已保存，${remaining.length} 处内容待调整`:result?.readiness?`草稿已保存，待调整：${result.readiness}`:'草稿已保存');
      if (!needsAdjustment) setEditing(false);
    } catch (cause) {
      const message=storyboardSaveError(cause);setSaveError(message);onNotify?.(message);
    } finally {savingRef.current=false;setSaving(false);}
  };
  const viewIssue = (issue: StoryboardIssue) => {
    const target=`${issue.shotIndex}-${issue.field}`;
    if(editing){const field=editorRef.current?.querySelector<HTMLTextAreaElement>(`[data-issue-field="${target}"]`);field?.focus();field?.scrollIntoView?.({block:'center'});return;}
    focusTarget.current=target;setActiveIndex(issue.variantIndex);setDraftDetail(variants[issue.variantIndex]);setSavedSnapshot(undefined);setEditing(true);
  };
  const textField = (shot: StoryboardShot, index: number, field: 'voiceover' | 'subtitle', label: string) => {
    const rules=validation?.constraints.find(rule=>rule.variantIndex===currentIndex&&rule.shotIndex===index)?.fields.filter(rule=>rule.field===field)??[];
    const fieldIssues=issues.filter(issue=>issue.variantIndex===currentIndex&&issue.shotIndex===index&&issue.field===field);
    const errorId=`${panelId}-${index}-${field}-error`;
    return <label><span className="storyboard-field-heading"><span>{label}</span><span className="storyboard-text-count" aria-hidden="true" data-invalid={fieldIssues.length>0} title={rules[0]?.recommended!==undefined?`建议控制在 ${rules[0].recommended} ${rules[0].unit==='words'?'个单词':'字'}以内；实际口播仍需检查语音时长`:undefined}>
      {rules.map((rule,i)=><span key={i}>{countStoryboardText(shot[field]??'',rule.counting)} / {rule.limit} {rule.unit==='words'?'词':'字'}</span>)}
    </span></span><textarea aria-label={label} data-issue-field={`${index}-${field}`} aria-invalid={fieldIssues.length>0} aria-describedby={fieldIssues.length?errorId:undefined} value={shot[field]??''} onChange={e=>updateDraftShot(index,{[field]:e.target.value})}/>
      {fieldIssues.length>0&&<span id={errorId} className="storyboard-field-error">{fieldIssues.map(issue=>issue.message).join('；')}</span>}
    </label>;
  };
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
            <FissionCountInput max={maxCount} value={targetCount} disabled={disabled || storyboardBusy || editing} onChange={onCountChange} testId="content.storyboard.count" />
            <span>版</span>
          </label>}
        </div>
        {variants.length > 1 && <div className="storyboard-tabs" role="tablist" aria-label="分镜脚本版本">
          {variants.map((_, index) => <button key={index} id={panelId + '-tab-' + index} disabled={editing} type="button" role="tab" aria-selected={index === Math.min(activeIndex, variants.length - 1)} aria-controls={panelId} className="btn outline small" onClick={() => setActiveIndex(index)}>脚本 {index + 1}{issues.some(issue=>issue.variantIndex===index)&&<span className="storyboard-issue-badge">{issues.filter(issue=>issue.variantIndex===index).length} 处待调整</span>}</button>)}
        </div>}
        {storyboard && storyboardDetail ? (
          <div id={panelId} aria-labelledby={variants.length > 1 ? panelId + '-tab-' + Math.min(activeIndex, variants.length - 1) : undefined} className="storyboard-detail" data-testid="content.storyboard.detail" role={variants.length > 1 ? 'tabpanel' : undefined}>
            <p className="storyboard-headline">
              {storyboardDetail.title ?? '商品专属分镜脚本'}
              {storyboardDetail.durationSeconds ? ` · ${storyboardDetail.durationSeconds}s` : ''}
            </p>
            {!editing && storyboardDetail.referenceAdaptation && <details aria-label="参考适配结果">
              <summary>参考适配 · {storyboardDetail.referenceAdaptation.evidence.status === 'partial' ? '部分证据' : '证据可用'} · {storyboardDetail.referenceAdaptation.review ? (storyboardDetail.referenceAdaptation.review.checks.every(check => check.passed) ? '已审核' : '有优化建议') : storyboardConfirmed ? '已确认' : '待复核'}</summary>
              <p><b>适配方向：</b>{storyboardDetail.referenceAdaptation.selected.angle}</p>
              <p>{storyboardDetail.referenceAdaptation.selected.whyItFitsProduct}</p>
              <dl>{storyboardDetail.referenceAdaptation.selected.mappings.map(mapping => <div key={mapping.mechanismId}>
                <dt>{storyboardDetail.referenceAdaptation?.mechanisms.find(mechanism => mechanism.id === mapping.mechanismId)?.function} · {({ retain: '保留', replace: '替换', omit: '舍弃' } as Record<string, string>)[mapping.decision] ?? mapping.decision}</dt>
                <dd>{mapping.expression}（{mapping.reason}）</dd>
              </div>)}</dl>
              {storyboardDetail.referenceAdaptation.evidence.limitations.map((limitation, index) => <p key={index}>{limitation}</p>)}
              {storyboardDetail.referenceAdaptation.review?.checks.filter(check => !check.passed).map(check => <p key={check.dimension}>{check.reason}</p>)}
            </details>}
            {storyboardDetail.creativeConcept && <p><b>新创意：</b>{storyboardDetail.creativeConcept}</p>}
            {!operatorMode&&storyboardDetail.adaptationNotes && <p><b>改编说明：</b>{storyboardDetail.adaptationNotes}</p>}
            {storyboardDetail.performanceDirection && <p><b>配音情绪：</b>{storyboardDetail.performanceDirection}</p>}
            {storyboardDetail.uncompiledMetadata&&<details><summary>待完善的辅助资料原文</summary><pre>{JSON.stringify(storyboardDetail.uncompiledMetadata,null,2)}</pre></details>}
            {!operatorMode&&!!storyboardDetail.logicSteps?.length && <LogicBreakdown title="仿写脚本逻辑拆解" steps={storyboardDetail.logicSteps} />}
            {operatorMode&&<section className="creative-voiceover" aria-label="完整新口播"><h4>完整新口播</h4><p>{shots.map(s=>s.voiceover).filter(Boolean).join('\n')}</p></section>}
            <FissionScriptTable rows={rows} showAnalysis={!operatorMode} testId="content.storyboard.table" renderExtra={row => {
              const shot = shots[Number(row.id)];
              return !operatorMode&&shot.videoPrompt ? <details><summary>生成提示词 · 商品事实 {shot.factIds?.join('、')}</summary><p>{shot.videoPrompt}</p></details> : null;
            }} />
            {storyboardDetail.musicSuggestion ? <small>背景音乐：{storyboardDetail.musicSuggestion}</small> : null}
            {storyboardDetail.publishCopy ? <small>发布文案：{storyboardDetail.publishCopy}</small> : null}
            <ProductionTips tips={storyboardDetail.productionTips ?? []} />
            {editing && draftDetail && <div ref={editorRef} className="storyboard-edit-panel" data-testid="content.storyboard.edit-panel" aria-busy={saving}>
              <fieldset className="storyboard-editor-fields" disabled={saving}>
              <label>脚本标题<input value={draftDetail.title ?? ''} onChange={e => updateDraft({ title: e.target.value })} /></label>
              <label>新创意<textarea value={draftDetail.creativeConcept ?? ''} onChange={e => updateDraft({ creativeConcept: e.target.value })} /></label>
              {!operatorMode&&<label>改编说明<textarea value={draftDetail.adaptationNotes ?? ''} onChange={e => updateDraft({ adaptationNotes: e.target.value })} /></label>}
              {(draftDetail.shots ?? []).map((shot, index) => <fieldset key={index}><legend>镜头 {index + 1}{shot.durationSeconds?` · ${shot.durationSeconds} 秒`:''}</legend>
                {!operatorMode&&<label>镜头分析<textarea value={shot.analysis ?? ''} onChange={e => updateDraftShot(index, { analysis: e.target.value })} /></label>}
                {canProjectDirectorPlan(shot.shotPlan)?<DirectorShotEditor plan={shot.shotPlan} onChange={plan=>updateDraftShot(index,{shotPlan:plan})}/>:<><label>画面<textarea value={shot.visual ?? ''} onChange={e => updateDraftShot(index, { visual: e.target.value })} /></label>{shot.shotPlan&&<details><summary>待完善的执行计划</summary><pre>{JSON.stringify(shot.shotPlan,null,2)}</pre></details>}</>}
                {!shot.shotPlan && draftDetail.storyTimeline && <StoryBeatEditor
                  timeline={draftDetail.storyTimeline}
                  start={(draftDetail.shots??[]).slice(0,index).reduce((sum,s)=>sum+(s.durationSeconds??0),0)}
                  duration={shot.durationSeconds??0}
                  onChange={storyTimeline=>updateDraft({storyTimeline})}
                />}
                {textField(shot,index,'voiceover','口播')}
                {textField(shot,index,'subtitle','字幕/花字')}
                {!shot.shotPlan&&<><label>运镜<textarea value={shot.camera ?? ''} onChange={e => updateDraftShot(index, { camera: e.target.value })} /></label>
                <label>转场<textarea value={shot.transition ?? ''} onChange={e => updateDraftShot(index, { transition: e.target.value })} /></label>
                <label>音效<textarea value={shot.soundEffect ?? ''} onChange={e => updateDraftShot(index, { soundEffect: e.target.value })} /></label></>}
              </fieldset>)}
              {draftDetail.continuityContracts && <ContinuityStateEditor contracts={draftDetail.continuityContracts} onChange={continuityContracts=>updateDraft({continuityContracts})}/>}
              </fieldset>
            </div>}
          </div>
        ) : null}
        {operatorMode && storyboard && storyboardDetail && <p className="storyboard-confirmation-state" role="status" aria-label="分镜确认状态">
          {saving?'保存中':dirty?'脚本有未保存修改':storyboardConfirming?(draftFirst?'正在保存分镜确认…':'正在审核并确认分镜…'):confirmationReason || (variants.length !== targetCount ? '版本数量与目标不一致，需补齐或重新创作后确认' : storyboardConfirmed ? `本条素材的 ${variants.length} 版分镜已确认` : confirmationError?'分镜确认失败，尚未确认':'分镜待确认；修改资料或脚本后需重新确认')}
        </p>}
        {storyboard&&!editing&&claimReminders.length>0&&<details key={currentIndex} className="storyboard-claim-warnings" aria-label="营销表达提醒" open>
          <summary>表达提醒 · {claimReminders.length} 项（不影响确认）</summary>
          <ul>{claimReminders.map((message,index)=><li key={index}>{message}</li>)}</ul>
        </details>}
        {issues.length>0&&<div className="storyboard-issues" aria-label="分镜待调整内容"><strong>{issues.length} 处内容待调整</strong><ul>{issues.map((issue,index)=><li key={index}><span>第 {issue.variantIndex+1} 版 · {issue.message}</span><button type="button" className="btn outline small" disabled={saving||(editing&&issue.variantIndex!==currentIndex)||issue.field==='durationSeconds'} onClick={()=>viewIssue(issue)}>查看问题</button></li>)}</ul></div>}
        {saveStatus&&!storyboardConfirming&&!confirmationError&&<p className="storyboard-save-status" role="status">{storyboardConfirmed?'已保存 · 已确认':saveStatus}{dirty?' · 有新修改':''}</p>}
        {saveError&&<div className="storyboard-save-error" role="alert">{saveError}</div>}
        {confirmationError&&!storyboardConfirming&&!storyboardConfirmed&&<div className="storyboard-save-error" role="alert" aria-label="分镜确认失败原因">{confirmationError}</div>}
        {storyboard && storyboardDetail && (onStoryboardSave || onStoryboardConfirm) && <div className="storyboard-actions">
          {onStoryboardSave && (editing ? <><button type="button" className="btn outline" disabled={saving||storyboardBusy || disabled} onClick={() => { setEditing(false); setDraftDetail(storyboardDetail);setSaveError(''); }}>{savedSnapshot===snapshot?'结束编辑':'取消编辑'}</button><button type="button" className="btn primary" disabled={saving||storyboardBusy || disabled} onClick={() => void saveDraft()}>{saving?<RefreshCw size={16} className="storyboard-saving-icon" aria-hidden="true"/>:<Save size={16} aria-hidden="true"/>}{saving?'保存中…':saveError?'重试保存':'保存草稿'}</button></> : <button type="button" className="btn outline" disabled={storyboardBusy || disabled} onClick={() => {setSavedSnapshot(undefined);setSaveStatus('');setSaveError('');setEditing(true);}}>编辑脚本</button>)}
          {onStoryboardConfirm && <button type="button" className="btn primary" aria-busy={storyboardConfirming} disabled={editing || storyboardBusy || disabled || storyboardConfirmed || Boolean(confirmationReason) || (operatorMode && variants.length !== targetCount)} onClick={onStoryboardConfirm}>{storyboardConfirming&&<RefreshCw size={16} className="storyboard-saving-icon" aria-hidden="true"/>}{storyboardConfirming?(draftFirst?'确认中…':'审核确认中…'):storyboardConfirmed ? '该条分镜已确认' : confirmationError?'重试确认分镜':'确认分镜'}</button>}
        </div>}
        <button className="btn outline" disabled={disabled || storyboardBusy || editing} onClick={() => {
          if (storyboardDisabledReason) {
            onBlocked?.(storyboardDisabledReason);
            return;
          }
          onStoryboard();
        }} data-testid="content.storyboard.generate">
          {storyboard ? <RefreshCw size={16} aria-hidden="true" /> : <Clapperboard size={16} aria-hidden="true" />}
          {storyboardLoading ? '生成中…' : storyboard && missingCount > 0 ? `补齐分镜脚本（还差 ${missingCount} 版）` : storyboard ? `重新生成 ${targetCount} 版分镜脚本` : `生成 ${targetCount} 版 AI 分镜脚本`}
        </button>
      </div>
      {error ? <div className="form-error" role="alert">{error}</div> : null}
    </Card>
  </>;
}
