import { normalizeReferenceAdaptation } from './reference-adaptation';
import { useFailureState } from '../../app/useFailureFeedback';
import { useOperationFeedback } from '../../components/useOperationFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { logOperation } from '../../services/operation-log';
import { useOptionalPlatformState } from '../../app/usePlatformState';
import { apiClient, apiMode } from '../../services/api-client';
import type { FissionAsset, FissionInput } from '../../features/workspace/types';
import type { AnalysisDraft, PersistedFission } from '../../app/types';
import type { VideoMaterial } from '../../features/workspace/types';
import { OriginalCreativePanel } from './OriginalCreativePanel';
import { FissionResults } from './FissionResults';
import { FissionAnalysis } from './FissionAnalysis';
import { FissionTasks, type StoryboardDetail, type StoryboardShot } from './FissionTasks';
import { FissionConfig } from './FissionConfig';
import { isAnalysisSourceAvailable, isGenerationSourceAvailable, sourceVideoMetadata } from './fission-source';
import type { AnalysisFramePreview } from './FissionAnalysis';
import { FissionPipelinePanel, type Transcript, type ShotMatch } from './FissionPipelinePanel';
import { TranscriptReviewPanel } from './TranscriptReviewPanel';
import { fissionPipelineApi, type TranscriptReview } from '../../services/fission-pipeline-api';
import { taskProgress, taskProgressInfo } from '../../components/task-progress';
import { FissionValidationModal } from './FissionValidationModal';
import { FissionStageActivity, type FissionStage, type FissionStageTask } from './FissionStageActivity';
import { methodLogicSteps, normalizeLogicSteps, normalizeProductionTips, type LogicStep } from './script-presentation';

type ContentFissionPageProps = {
  count: number;
  approved: boolean;
  persistedFission?: PersistedFission;
  productId?: string;
  recreationSessionId?: string;
  videoId?: string;
  sourceMaterial?: VideoMaterial;
  sourceLoading?: boolean;
  sourceError?: string;
  autoAnalyze?: boolean;
  selectedVideoCount?: number;
  generate?: (input: FissionInput) => Promise<FissionAsset[]>;
  generatedMaterials?: VideoMaterial[];
  onGeneratedMaterialsChange?: () => void;
  onOpenReview?: () => void;
  onFissionChange?: (fission: PersistedFission) => void;
  onDraftChange?: (draft: Partial<PersistedFission>) => void;
  onUnsavedChange?: (dirty:boolean) => void;
  batchActions?: { pendingStage?: 'prepare' | 'storyboard' | 'generate' | 'retry'; busy: boolean; tasks?: Array<FissionStageTask & { stage: string }>; paused?: boolean; storyboardConfirmed?: boolean; analyze: () => void; storyboard: () => void; generate: () => void; saveStoryboard?: (detail: StoryboardDetail) => void; confirmStoryboard?: () => void };
  onCountChange: (count: number) => void;
  onApprovedChange: (approved: boolean) => void;
  onNotify: (message: string) => void;
  startAction?: (title: string, detail?: string) => void;
  finishAction?: () => void;
  updateAction?: (progress: number | null, detail?: string) => void;
  onPushToAdflow: () => void;
  onChangeVideo?: () => void;
};


type AnalysisTask = Awaited<ReturnType<typeof apiClient.generationTasks.get>>;

async function waitForGenerationTask(taskId: string, attempts = 1125, onProgress?: (progress: number, task: AnalysisTask) => void, signal?: AbortSignal) {
  let last = await apiClient.generationTasks.get(taskId);
  for (let index = 0; index < attempts && last.status !== 'succeeded' && last.status !== 'failed' && last.status !== 'cancelled'; index += 1) {
    signal?.throwIfAborted();
    onProgress?.(last.progress, last);
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => { window.clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
      const timer = window.setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, 800);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    last = await apiClient.generationTasks.get(taskId);
  }
  signal?.throwIfAborted();
  onProgress?.(last.progress, last);
  return last;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function partialTranscript(task: AnalysisTask): Transcript | null {
  const evidence = asRecord(asRecord(asRecord(task.providerResult)?.metadata)?.analysisEvidence);
  const raw = asRecord(evidence?.transcript);
  if (evidence?.audioAnalyzed !== true || !Array.isArray(raw?.segments) || !raw.segments.length) return null;
  const segments: Transcript['segments'] = [];
  for (const value of raw.segments) {
    const item = asRecord(value);
    if (!item || typeof item.start !== 'number' || !Number.isFinite(item.start) || item.start < 0 ||
      typeof item.end !== 'number' || !Number.isFinite(item.end) || item.end <= item.start || !asText(item.text)) return null;
    segments.push({ start: item.start, end: item.end, text: item.text as string });
  }
  return { model: asText(raw.model) ?? '', segments };
}

function structuredOutput(parameters: Record<string, unknown> | undefined): Record<string, unknown> | null {
  const record = asRecord(parameters);
  return asRecord(record?.aiStructuredOutput);
}

function normalizeStoryboard(value: unknown): StoryboardDetail | null {
  const raw = asRecord(value);
  if (!raw) return null;
  if (Array.isArray(raw.variants)) {
    const variants = raw.variants.map(normalizeStoryboard).filter((plan): plan is StoryboardDetail => plan !== null);
    return variants.length ? { ...variants[0], variants } : null;
  }
  const shots: StoryboardShot[] = (Array.isArray(raw.shots) ? raw.shots : [])
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null)
    .map((item) => ({
      index: typeof item.index === 'number' ? item.index : undefined,
      timeRange: asText(item.timeRange),
      visual: asText(item.visual),
      subtitle: asText(item.subtitle),
      voiceover: asText(item.voiceover),
      camera: asText(item.camera),
      transition: asText(item.transition),
      logicStage: asText(item.logicStage),
      analysis: asText(item.analysis),
      soundEffect: asText(item.soundEffect),
      sourceStartSeconds: typeof item.sourceStartSeconds === 'number' ? item.sourceStartSeconds : undefined,
      sourceEndSeconds: typeof item.sourceEndSeconds === 'number' ? item.sourceEndSeconds : undefined,
      sellingPoint: asText(item.sellingPoint),
      durationSeconds: typeof item.durationSeconds === 'number' ? item.durationSeconds : undefined,
      videoPrompt: asText(item.videoPrompt),
      ...(asRecord(item.shotPlan) ? { shotPlan: item.shotPlan as StoryboardShot['shotPlan'] } : {}),
      factIds: Array.isArray(item.factIds) ? item.factIds.filter((id): id is number => typeof id === 'number') : [],
    }));
  const detail: StoryboardDetail = {
    ...(normalizeReferenceAdaptation(raw.referenceAdaptation) ? raw : {}),
    referenceAdaptation: normalizeReferenceAdaptation(raw.referenceAdaptation),
    adaptation:asRecord(raw.adaptation)??undefined,
    title: asText(raw.title),
    creativeConcept: asText(raw.creativeConcept),
    adaptationNotes: asText(raw.adaptationNotes),
    logicSteps: normalizeLogicSteps(raw.logicSteps),
    productionTips: normalizeProductionTips(raw.productionTips),
    performanceDirection: asText(raw.performanceDirection),
    durationSeconds: typeof raw.durationSeconds === 'number' ? raw.durationSeconds : shots.reduce((sum, shot) => sum + (shot.durationSeconds ?? 0), 0) || undefined,
    shots,
    musicSuggestion: asText(raw.musicSuggestion),
    publishCopy: asText(raw.publishCopy),
  };
  if (!detail.title && !detail.durationSeconds && shots.length === 0 && !detail.musicSuggestion && !detail.publishCopy) return null;
  return detail;
}

function normalizeAnalysis(value: unknown, fallback: AnalysisDraft): AnalysisDraft {
  const raw = asRecord(value);
  if (!raw) return fallback;
  return {
    scene: asText(raw.scene) ?? fallback.scene,
    person: asText(raw.person) ?? fallback.person,
    product: asText(raw.product) ?? fallback.product,
    mood: asText(raw.mood) ?? fallback.mood,
    hook: asText(raw.hook) ?? fallback.hook,
    audience: asText(raw.audience) ?? fallback.audience,
    direction: asText(raw.direction) ?? fallback.direction,
    reason: asText(raw.reason) ?? fallback.reason,
  };
}

async function loadLatestStructuredOutput(taskId: string): Promise<Record<string, unknown> | null> {
  const versions = await apiClient.generationTasks.versions(taskId);
  return structuredOutput(versions[0]?.parameters);
}

async function loadFrameAnalysis(taskId: string, includeSpeech = true) {
  const versions = await apiClient.generationTasks.versions(taskId);
  const version = versions.find(item => item.origin !== 'manual-edit' && structuredOutput(item.parameters));
  const output = structuredOutput(version?.parameters);
  const evidence = asRecord(version?.parameters?.analysisEvidence);
  const visual = evidence?.analysisBasis === 'video-frames';
  const frames: AnalysisFramePreview[] = (Array.isArray(evidence?.frames) ? evidence.frames : [])
    .flatMap(item => {
      const value = asRecord(item);
      return value && typeof value.timestampSeconds === 'number' ? [{ timestampSeconds: value.timestampSeconds, url: asText(value.url) }] : [];
    });
  const rawTranscript = asRecord(evidence?.transcript);
  const segments = (Array.isArray(rawTranscript?.segments) ? rawTranscript.segments : []).flatMap(item => {
    const value = asRecord(item);
    return value && typeof value.start === 'number' && typeof value.end === 'number' && asText(value.text)
      ? [{ start: value.start, end: value.end, text: value.text as string }] : [];
  });
  const review = includeSpeech && evidence?.transcriptReviewRequired === true ? await fissionPipelineApi.transcript(taskId) : null;
  const transcript: Transcript | null = review ? review.transcript : evidence?.audioAnalyzed === true && segments.length ? { model: asText(rawTranscript?.model) ?? '', segments } : null;
  const matches: ShotMatch[] = (Array.isArray(output?.shots) ? output.shots : []).flatMap(item => {
    const shot = asRecord(item);
    return shot && typeof shot.sourceStartSeconds === 'number' && typeof shot.sourceEndSeconds === 'number' && asText(shot.sellingPoint)
      ? [{ sourceStartSeconds: shot.sourceStartSeconds, sourceEndSeconds: shot.sourceEndSeconds, sellingPoint: shot.sellingPoint as string, visual: asText(shot.visual),
        logicStage: asText(shot.logicStage), analysis: asText(shot.analysis), camera: asText(shot.camera), transition: asText(shot.transition), soundEffect: asText(shot.soundEffect) }] : [];
  });
  return { output, visual, frames, transcript, review, matches, method: asRecord(output?.creativeMethod) };
}

function PageHeader({ actions }: { actions?: ReactNode }) {
  return <div className="page-header fission-page-header">
    <div><span className="eyebrow">视频复刻工作台</span><h2>从一条参考视频，生成一组增长素材</h2><p className="fission-page-lead">先核对原片逻辑和商品资料，再确认分镜与批量生成。</p></div>
    <div className="page-actions">{actions}</div>
  </div>;
}

export function ContentFissionPage({ count, approved, persistedFission, productId, recreationSessionId, videoId, sourceMaterial, sourceLoading = false, sourceError = '', autoAnalyze = false, selectedVideoCount = 1, generate = apiClient.content.generate, generatedMaterials = [], onGeneratedMaterialsChange, onOpenReview, onFissionChange, onDraftChange, onUnsavedChange, batchActions, onCountChange, onApprovedChange, onNotify, startAction: startActionProp, finishAction: finishActionProp, updateAction: updateActionProp, onPushToAdflow, onChangeVideo }: ContentFissionPageProps) {
  const { operation: savingAnalysis, run: runSave } = useOperationFeedback();
  const platformState = useOptionalPlatformState();
  const startAction = startActionProp ?? platformState?.startAction ?? (() => undefined);
  const finishAction = finishActionProp ?? platformState?.finishAction ?? (() => undefined);
  const updateAction = updateActionProp ?? platformState?.updateAction ?? (() => undefined);
  const [running, setRunning] = useState(false);
  const [localTasks, setLocalTasks] = useState<Partial<Record<FissionStage, FissionStageTask>>>({});
  const trackTask = (stage: FissionStage, task: AnalysisTask) => setLocalTasks(current => ({
    ...current, [stage]: { id: task.id, status: task.status, progress: task.progress, progressInfo: task.progressInfo ?? taskProgressInfo(task), error: task.errorMessage ?? undefined },
  }));
  const [validationMessage, setValidationMessage] = useState('');
  const [generationError, setGenerationError] = useFailureState('视频裂变操作', true);
  const [storyboard, setStoryboard] = useState(Boolean(persistedFission?.storyboard && (apiMode !== 'server' || persistedFission.renderMode === 'ai-original')));
  const [videoReady, setVideoReady] = useState(Boolean(persistedFission?.generatedVideoReady && (apiMode !== 'server' || persistedFission.renderMode === 'ai-original')));
  const [advanced, setAdvanced] = useState(persistedFission?.advancedOpen ?? false);
  const [frame, setFrame] = useState(persistedFission?.frameIndex ?? 0);
  const nextAnalysis = (draft?: Partial<AnalysisDraft>): AnalysisDraft => apiMode === 'server'
    ? { scene: '', person: '', product: '', mood: '', hook: '', audience: '', direction: '', reason: '', ...(draft ?? {}) }
    : { scene: '居家生活', person: '25-30岁女性', product: '主推商品特写', mood: '真实可信', hook: '真实场景开箱，突出使用前后对比', audience: '25-30岁女性', direction: '测评对比', reason: '真实场景开箱', ...(draft ?? {}) };
  const initialAnalysis = nextAnalysis(persistedFission?.analysisByFrame?.[String(persistedFission.frameIndex ?? 0)]);
  const [analysis, setAnalysis] = useState<AnalysisDraft>(initialAnalysis);
  const [savedAnalysis, setSavedAnalysis] = useState<AnalysisDraft>(initialAnalysis);
  const [results, setResults] = useState<string[]>(persistedFission?.results ?? []);
  const [pendingReview, setPendingReview] = useState(false);
  const [productVideoTaskId, setProductVideoTaskId] = useState(persistedFission?.productVideoTaskId);
  const [batchTaskId, setBatchTaskId] = useState(persistedFission?.batchTaskId);
  const [storyboardLoading, setStoryboardLoading] = useState(false);
  const [stepError, setStepError] = useFailureState('视频裂变操作', true);
  const [storyboardOutput, setStoryboardOutput] = useState<Record<string, unknown> | undefined>(() => apiMode !== 'server' || persistedFission?.renderMode === 'ai-original' ? persistedFission?.storyboardOutput : undefined);
  const storyboardDetail = normalizeStoryboard(storyboardOutput);
  const storyboardCount = storyboardDetail?.variants?.length ?? (storyboardDetail ? 1 : 0);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [savedAnalysisTaskId, setSavedAnalysisTaskId] = useState<string | null>(persistedFission?.analysisTaskId ?? null);
  const [analysisError, setAnalysisError] = useFailureState('视频裂变操作', true);
  const [transcriptTaskId, setTranscriptTaskId] = useState<string | undefined>(persistedFission?.transcriptTaskId);
  const [transcriptPending, setTranscriptPending] = useState(persistedFission?.transcriptPending);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [transcriptError, setTranscriptError] = useFailureState('视频裂变操作', true);
  const [transcriptStatus, setTranscriptStatus] = useState('');
  const [resumeTranscript, setResumeTranscript] = useState(false);
  const [retryTranscript, setRetryTranscript] = useState(false);
  const [analysisFrames, setAnalysisFrames] = useState<AnalysisFramePreview[]>([]);
  const [visualEvidence, setVisualEvidence] = useState(false);
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [transcriptReview, setTranscriptReview] = useState<TranscriptReview | null>(null);
  const [transcriptDirty, setTranscriptDirty] = useState(false);
  const [productDirty,setProductDirty]=useState(false);
  const unsavedRef=useRef(onUnsavedChange);unsavedRef.current=onUnsavedChange;
  useEffect(()=>{unsavedRef.current?.(transcriptDirty||productDirty);},[transcriptDirty,productDirty]);
  const [shotMatches, setShotMatches] = useState<ShotMatch[]>([]);
  const [creativeMethod, setCreativeMethod] = useState<Record<string, unknown> | null>(null);
  const [logicSteps, setLogicSteps] = useState<LogicStep[]>([]);
  const [speechFrames, setSpeechFrames] = useState<AnalysisFramePreview[]>([]);
  const [originalReady, setOriginalReady] = useState({ product: false, video: false });
  const [storyboardTaskId, setStoryboardTaskId] = useState<string | undefined>(persistedFission?.storyboardTaskId);
  const visualSourceAvailable = isAnalysisSourceAvailable(sourceMaterial);
  const hasSavedAnalysis = Object.values(persistedFission?.analysisByFrame?.['0'] ?? {}).some((value) => typeof value === 'string' && value.trim());
  const [analysisStatus, setAnalysisStatus] = useState(hasSavedAnalysis ? '已保存分析结果' : '待分析');
  const [resumeAnalysis, setResumeAnalysis] = useState(Boolean(persistedFission?.analysisTaskId && !hasSavedAnalysis));
  const analysisController = useRef<AbortController | null>(null);
  const transcriptController = useRef<AbortController | null>(null);
  const transcriptRevision = useRef(0);
  const attemptedAutoAnalysis = useRef(false);
  const attemptedTranscriptRestore = useRef(false);
  const initialTranscriptTaskId = useRef(persistedFission?.transcriptTaskId);
  const pendingTranscriptTaskId = useRef(persistedFission?.transcriptPending ? persistedFission.transcriptTaskId : undefined);
  const analyzeRef = useRef<(taskId?: string) => Promise<void>>(async () => undefined);
  const transcribeRef = useRef<(taskId?: string) => Promise<void>>(async () => undefined);
  useEffect(() => {
    if (apiMode !== 'server' || !savedAnalysisTaskId || !hasSavedAnalysis) return;
    let active = true;
    void loadFrameAnalysis(savedAnalysisTaskId, false).then(result => {
      if (active) { setAnalysisFrames(result.frames); setVisualEvidence(result.visual); }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [savedAnalysisTaskId, hasSavedAnalysis]);
  useEffect(() => {
    // Older workflows stored both analyses under the same task ID.
    if (apiMode !== 'server' || transcriptTaskId || !savedAnalysisTaskId || !hasSavedAnalysis) return;
    let active = true;
    const revision = transcriptRevision.current;
    void loadFrameAnalysis(savedAnalysisTaskId).then(result => {
      if (active && revision === transcriptRevision.current && result.transcript) {
        setTranscript(result.transcript); setTranscriptReview(result.review); setTranscriptDirty(false);
        setShotMatches(result.matches); setCreativeMethod(result.method);
        setLogicSteps(normalizeLogicSteps(result.output?.logicSteps)); setSpeechFrames(result.frames);
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [savedAnalysisTaskId, transcriptTaskId, hasSavedAnalysis]);
  const inputError = apiMode === 'server' ? sourceError || (sourceLoading ? '' : !videoId ? '尚未选择源视频，请返回短视频筛选选择素材' : !sourceMaterial ? '所选源素材已不存在或无法读取，请重新选择视频' : '') : '';
  const storyboardDisabledReason = apiMode !== 'server' ? '' : !isGenerationSourceAvailable(sourceMaterial) ? '请先选择已下载或上传、可读取的参考视频。' : !transcript || !creativeMethod ? '请先完成口播转写与表现方法拆解。' : transcriptDirty || (transcriptReview?.reviewRequired && !transcriptReview.confirmed) ? '请先核查并确认语音转文字。' : !originalReady.product ? (recreationSessionId ? '请先上传复刻参考图并确认复刻资料。' : '请先确认并保存商品资料；没有商品主图时请上传参考图。') : '';
  const videoDisabledReason = storyboardDisabledReason || (apiMode === 'server' && !originalReady.video ? '请先保存 AI 视频生成连接和模型。' : '');
  const analysisBusy = analysisLoading || transcriptLoading;
  const pipelineBusy = analysisBusy || storyboardLoading || running || Boolean(batchActions?.busy);
  const stageTasks = (stage: FissionStage) => batchActions ? batchActions.tasks?.filter(t => t.stage === stage) ?? [] : localTasks[stage] ? [localTasks[stage]!] : [];
  const stageRunning = (stage: FissionStage) => stageTasks(stage).some(t => t.status === 'running');
  const stagePending = (stage: FissionStage) => batchActions?.pendingStage === stage ||
    (batchActions?.pendingStage === 'prepare' && (stage === 'analysis' || stage === 'transcript'));
  const stageActivity = (stage: FissionStage, loading: boolean) => {
    const tasks = stageTasks(stage);
    const submitting = loading || stagePending(stage);
    return tasks.length || submitting ? <FissionStageActivity stage={stage} state={{ tasks, paused: batchActions?.paused }} loading={submitting} submitting={stagePending(stage)} /> : undefined;
  };
  const speechAnalysisTaskId = transcriptTaskId ?? savedAnalysisTaskId;

  const workflowSteps = [
    { label: '素材与口播', done: Boolean(transcript), active: !transcript },
    { label: '画面与商品', done: Boolean(originalReady.product && (apiMode !== 'server' || originalReady.video)), active: Boolean(transcript) && !storyboard },
    { label: '确认分镜', done: Boolean(storyboard && (batchActions ? batchActions.storyboardConfirmed : true)), active: Boolean(storyboard) && !videoReady },
    { label: '生成成片', done: Boolean(results.length || generatedMaterials.length), active: Boolean(videoReady || results.length || generatedMaterials.length) },
  ];
  const activeWorkflowStep = workflowSteps.findIndex(step => step.active);
  const workflowStatus = pipelineBusy ? '正在处理当前步骤' : generationError || analysisError || stepError ? '有一步需要处理' : results.length || generatedMaterials.length ? '成片已生成，可继续导出' : storyboard ? '分镜已准备好，请确认后生成' : transcript ? '分析已完成，请继续确认素材与分镜' : '等待开始分析';
  const scrollToSection = (selector: string) => document.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const showValidation = (message: string) => {
    if (message.trim()) setValidationMessage(message);
  };

  const persist = (next: Partial<PersistedFission>) => onFissionChange?.({
    sourceVideoId: videoId,
    sourceProductId: productId,
    analysisTaskId: savedAnalysisTaskId ?? undefined,
    transcriptTaskId,
    transcriptPending,
    storyboardTaskId,
    productVideoTaskId,
    renderMode: apiMode === 'server' ? 'ai-original' : undefined,
    batchTaskId,
    storyboardOutput,
    frameIndex: frame,
    analysisByFrame: { ...(persistedFission?.analysisByFrame ?? {}), [String(frame)]: analysis },
    storyboard,
    storyboardVersion: persistedFission?.storyboardVersion ?? 0,
    generatedVideoReady: videoReady,
    generatedVideoVersion: persistedFission?.generatedVideoVersion ?? 0,
    results,
    advancedOpen: advanced,
    ...next,
  });
  const saveStoryboardEdit = (detail: StoryboardDetail) => {
    const output = detail as unknown as Record<string, unknown>;
    setStoryboardOutput(output);
    setStoryboard(true);
    persist({ storyboard: true, storyboardOutput: output });
    onNotify('分镜修改已保存，请确认后再开始生成');
  };
  const persistRef = useRef(persist);
  persistRef.current = persist;

  const onDraftRef = useRef(onDraftChange); onDraftRef.current = onDraftChange;
  const draftSnapshot = JSON.stringify({ frameIndex:frame,analysisByFrame:{...(persistedFission?.analysisByFrame??{}),[String(frame)]:analysis},advancedOpen:advanced });
  const previousDraft = useRef(draftSnapshot);
  useEffect(() => {
    if(previousDraft.current===draftSnapshot)return;
    previousDraft.current=draftSnapshot;
    onDraftRef.current?.(JSON.parse(draftSnapshot));
  },[draftSnapshot]);
  useEffect(() => {
    if(!batchActions||!transcriptTaskId)return;
    let active=true;
    void loadFrameAnalysis(transcriptTaskId).then(result=>{
      if(!active)return;
      setTranscript(result.transcript);setTranscriptReview(result.review);setShotMatches(result.matches);setCreativeMethod(result.method);
      setLogicSteps(normalizeLogicSteps(result.output?.logicSteps));setSpeechFrames(result.frames);
    }).catch(()=>undefined);
    return ()=>{active=false;};
  },[Boolean(batchActions),transcriptTaskId]);

  const generateStoryboard = async () => {
    if(batchActions){batchActions.storyboard();return;}
    setLocalTasks(current => ({ ...current, storyboard: undefined }));
    setStepError('');
    setGenerationError('');
    startAction('正在生成 AI 分镜脚本', '正在拆解镜头节奏与文案结构…');
    setStoryboardLoading(true);
    if (apiMode !== 'server') {
      // 演示模式下先把工作流推进到下一步，让连续点击和键盘操作不会被异步演示延迟阻断；
      // 遮罩层会持续展示到模拟处理完成，期间按钮仍保持“生成中”状态。
      setStoryboard(true);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 700));
      updateAction(null, '正在整理生成结果…');
      persist({ storyboard: true, storyboardVersion: (persistedFission?.storyboardVersion ?? 0) + 1 });
      logOperation('content.storyboard.generate');
      setStoryboardLoading(false);
      finishAction();
      return;
    }
    updateAction(null, '正在提交 AI 生成任务…');
    if ((!productId && !recreationSessionId) || !videoId) {
      const message = recreationSessionId ? '请先完成复刻资料和参考视频选择，再执行 AI 生成' : '请先完成商品选品和视频素材选择，再执行 AI 生成';
      setStepError(message);
      showValidation(message);
      setStoryboardLoading(false);
      finishAction();
      return;
    }
    if (storyboardDisabledReason) {
      const message = storyboardDisabledReason;
      setStepError(message);
      showValidation(message);
      setStoryboardLoading(false);
      finishAction();
      return;
    }
    try {
      const task = await apiClient.generationTasks.create({
        type: 'storyboard',
        ...(productId ? { productId } : {}),
        videoId,
        parameters: { analysis, frameIndex: frame, source: 'content-fission', renderMode: 'ai-original', recreationSessionId, analysisTaskId: transcriptTaskId ?? savedAnalysisTaskId, storyboardTaskId, count, appendStoryboard: Boolean(storyboardTaskId && storyboardCount > 0 && storyboardCount < count), sourceVideo: sourceVideoMetadata(sourceMaterial) },
        async: true,
      });
      updateAction(null, '任务已提交，正在处理素材…');
      trackTask('storyboard', task);
      const finished = await waitForGenerationTask(task.id, 1125, (_progress, current) => { trackTask('storyboard', current); const measured = taskProgress(current); updateAction(measured.value, measured.label); });
      updateAction(null, '正在读取生成结果…');
      if (finished.status === 'failed') {
        const detail = finished.errorMessage ?? finished.errorCode;
        throw new Error(detail ? `生成失败：${detail}` : 'AI 分镜脚本生成失败，请到生成任务中心查看');
      }
      if (finished.status === 'succeeded') {
        const output = await loadLatestStructuredOutput(finished.id);
        const detail = normalizeStoryboard(output);
        if (!detail) throw new Error('AI 分镜任务未返回结构化内容，不能继续生成视频，请重试或到生成任务中心查看');
        setStoryboardOutput(output ?? undefined);
        setStoryboard(true);
        setStoryboardTaskId(finished.id);
        setVideoReady(false);
        setProductVideoTaskId(undefined); setBatchTaskId(undefined); setResults([]); setPendingReview(false);
        persist({ storyboardTaskId: finished.id, productVideoTaskId: undefined, batchTaskId: undefined, results: [], storyboard: true, generatedVideoReady: false, storyboardOutput: output ?? undefined, storyboardVersion: (persistedFission?.storyboardVersion ?? 0) + 1 });
        logOperation('content.storyboard.generate', (detail.shots?.length ?? 0) + ' shots');
        onNotify(`已生成 ${detail.variants?.length ?? 1} 版 AI 分镜脚本`);
      } else {
        setStepError('任务仍在处理中，请在生成任务中心查看进度和结果');
        onNotify('分镜脚本生成中，请稍后到生成任务中心查看');
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '生成任务提交失败';
      setStepError(message);
      showValidation(message);
    } finally {
      setStoryboardLoading(false);
      finishAction();
    }
  };

  const runFrameAnalysis = async (existingTaskId?: string, transcribeAudio = false, retryFailed = false) => {
    if(batchActions){batchActions.analyze();return;}
    const taskStage = transcribeAudio ? 'transcript' : 'analysis';
    setLocalTasks(current => ({ ...current, [taskStage]: undefined }));
    const setError = transcribeAudio ? setTranscriptError : setAnalysisError;
    const setStatus = transcribeAudio ? setTranscriptStatus : setAnalysisStatus;
    const setLoading = transcribeAudio ? setTranscriptLoading : setAnalysisLoading;
    const setResume = transcribeAudio ? setResumeTranscript : setResumeAnalysis;
    const taskController = transcribeAudio ? transcriptController : analysisController;
    setError('');
    if (apiMode !== 'server') {
      showValidation('演示模式下未接入真实大模型，请配置服务端模型后再执行单帧分析');
      return;
    }
    if (inputError || sourceLoading) {
      const message = inputError || '源素材正在加载，请稍后再试';
      setError(message);
      showValidation(message);
      return;
    }
    if (analysisController.current || transcriptController.current) return;
    if (transcribeAudio && !visualSourceAvailable) { showValidation('请先上传可读取的原视频'); return; }
    const controller = new AbortController();
    taskController.current = controller;
    setLoading(true);
    if (transcribeAudio) {
      attemptedTranscriptRestore.current = true;
      transcriptRevision.current += 1;
      if (!existingTaskId) setTranscript(null);
      setTranscriptReview(null); setTranscriptDirty(false); setShotMatches([]); setCreativeMethod(null);
      setLogicSteps([]); setSpeechFrames([]);
    }
    setStatus(existingTaskId ? '正在读取已有分析任务…' : transcribeAudio ? '正在提交口播转写与镜头匹配…' : visualSourceAvailable ? '正在提交原视频画面分析…' : '正在提交素材信息分析…');
    let submittedTaskId = existingTaskId;
    let terminalTask = false;
    let hasSavedTranscript = false;
    try {
      if (retryFailed && existingTaskId) {
        terminalTask = true;
        await apiClient.generationTasks.retry(existingTaskId);
        terminalTask = false;
      }
      const taskId = existingTaskId ?? (await apiClient.generationTasks.create({
        type: 'frame-analysis',
        ...(productId ? { productId } : {}),
        videoId,
        parameters: { analysis, frameIndex: frame, source: 'content-fission', renderMode: 'ai-original', recreationSessionId, transcribeAudio, analysisBasis: visualSourceAvailable ? 'video-frames' : 'metadata-only', sourceVideo: sourceVideoMetadata(sourceMaterial) },
        async: true,
      })).id;
      submittedTaskId = taskId;
      controller.signal.throwIfAborted();
      if (transcribeAudio) {
        setTranscriptTaskId(taskId);
        setRetryTranscript(false);
        if (!existingTaskId || retryFailed) { pendingTranscriptTaskId.current = taskId; setTranscriptPending(true); }
      } else setSavedAnalysisTaskId(taskId);
      persistRef.current(transcribeAudio ? { transcriptTaskId: taskId, transcriptPending: pendingTranscriptTaskId.current === taskId } : { analysisTaskId: taskId });
      const finished = await waitForGenerationTask(taskId, 2250, (progress, task) => {
        trackTask(taskStage, task);
        if (transcribeAudio) {
          const speech = partialTranscript(task);
          if (speech) { hasSavedTranscript = true; setTranscript(speech); }
          const metadata = asRecord(asRecord(task.providerResult)?.metadata);
          const stage = metadata?.analysisStage;
          if (stage === 'transcribing' && !metadata?.transcriptCheckpoint) {
            hasSavedTranscript = false; setTranscript(null);
          }
          const label = stage === 'reading' ? '正在读取原视频与抽帧' : stage === 'transcribing' ? '正在识别口播与时间戳' : stage === 'proofreading' ? '正在核查品牌名称、错字与语句逻辑' : stage === 'matching' ? metadata?.transcriptReused ? '已复用保存的口播，正在重试镜头匹配' : '口播已保存，正在匹配镜头与卖点' : '口播分析任务排队中';
          const measured = taskProgress(task);
          setStatus(measured.value === null ? label : label + ' · ' + measured.label);
        } else setStatus(taskProgress(task).label);
      }, controller.signal);
      terminalTask = finished.status === 'failed' || finished.status === 'cancelled';
      if (terminalTask) {
        if (transcribeAudio) setRetryTranscript(finished.status === 'failed');
        const detail = finished.errorMessage ?? finished.errorCode;
        const label = transcribeAudio ? '口播分析失败' : visualSourceAvailable ? '原视频画面分析失败' : '素材信息分析失败';
        throw new Error(detail ? `${label}：${detail}` : `${label}，请到生成任务中心查看`);
      }
      if (finished.status !== 'succeeded') {
        setResume(true);
        setStatus('任务仍在处理中，可继续查看结果或前往生成任务中心');
        return;
      }
      const { output, visual, frames, transcript: speech, review, matches } = await loadFrameAnalysis(finished.id, transcribeAudio);
      controller.signal.throwIfAborted();
      if (!output || (transcribeAudio ? !speech || !asRecord(output.creativeMethod) : !['scene', 'person', 'product', 'mood', 'hook', 'audience', 'direction', 'reason'].some((key) => asText(output[key])))) {
        terminalTask = true;
        throw new Error(transcribeAudio ? '口播任务未返回可用的转写与表现方法，请重试或到生成任务中心查看' : '分析任务未返回可用的结构化内容，请重试或到生成任务中心查看');
      }
      const invalidateOutputs = !existingTaskId || (transcribeAudio && pendingTranscriptTaskId.current === finished.id);
      const invalidated: Partial<PersistedFission> = invalidateOutputs ? { storyboard: false, generatedVideoReady: false, storyboardTaskId: undefined, storyboardOutput: undefined, productVideoTaskId: undefined, batchTaskId: undefined, results: [] } : {};
      if (invalidateOutputs) {
        setStoryboard(false); setVideoReady(false); setStoryboardTaskId(undefined); setStoryboardOutput(undefined);
        setProductVideoTaskId(undefined); setBatchTaskId(undefined); setResults([]); setPendingReview(false);
      }
      if (transcribeAudio) {
        pendingTranscriptTaskId.current = undefined; setTranscriptPending(false);
        setTranscript(speech); setTranscriptReview(review); setTranscriptDirty(false); setShotMatches(matches); setCreativeMethod(asRecord(output.creativeMethod));
        setLogicSteps(normalizeLogicSteps(output.logicSteps)); setSpeechFrames(frames);
        persistRef.current({ ...invalidated, transcriptTaskId: finished.id, transcriptPending: false });
      } else {
        const next = normalizeAnalysis(visual ? output : { ...output, scene: '', person: '', product: '', mood: '' }, nextAnalysis());
        setAnalysisFrames(frames); setVisualEvidence(visual); setAnalysis(next); setSavedAnalysis(next);
        persistRef.current({ ...invalidated, analysisTaskId: finished.id, analysisByFrame: { ...(persistedFission?.analysisByFrame ?? {}), [String(frame)]: next } });
      }
      setResume(false);
      setStatus(transcribeAudio ? '口播转写与镜头匹配已完成' : visual ? '原视频关键帧分析已完成；未分析音频' : '素材信息分析已完成；未分析原视频画面');
      logOperation('content.frame.analyze', output ? 'structured' : 'no structured output');
      onNotify(transcribeAudio ? '识别与镜头匹配已完成，请核查并确认文字' : '分析结果已回填；生成成片前还需完成口播转写与镜头匹配');
    } catch (cause) {
      if (controller.signal.aborted) return;
      const message = cause instanceof Error ? cause.message : '素材信息分析任务提交失败';
      setResume(Boolean(submittedTaskId && !terminalTask));
      setStatus(submittedTaskId && !terminalTask ? '任务已提交，读取进度失败；可继续查看已有任务' : transcribeAudio && hasSavedTranscript ? '口播与时间戳已保存，镜头匹配未完成；可重试，不必重复转写' : '分析失败');
      setError(message);
      showValidation(message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
      if (taskController.current === controller) taskController.current = null;
    }
  };

  analyzeRef.current = runFrameAnalysis;
  transcribeRef.current = taskId => runFrameAnalysis(taskId, true);
  useEffect(() => {
    return () => {
      analysisController.current?.abort(); analysisController.current = null;
      transcriptController.current?.abort(); transcriptController.current = null;
    };
  }, []);

  useEffect(() => {
    if (batchActions || apiMode !== 'server' || sourceLoading || inputError || !sourceMaterial || attemptedAutoAnalysis.current) return;
    if (!autoAnalyze && !resumeAnalysis) return;
    if (hasSavedAnalysis) return;
    // Defer submission so StrictMode's setup/cleanup replay cannot create duplicate tasks.
    const timer = window.setTimeout(() => {
      if (attemptedAutoAnalysis.current) return;
      attemptedAutoAnalysis.current = true;
      void analyzeRef.current(resumeAnalysis ? persistedFission?.analysisTaskId : undefined);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [autoAnalyze, sourceLoading, inputError, sourceMaterial?.id, resumeAnalysis, persistedFission?.analysisTaskId, hasSavedAnalysis]);

  useEffect(() => {
    if (batchActions || apiMode !== 'server' || !initialTranscriptTaskId.current || sourceLoading || inputError || analysisLoading || attemptedTranscriptRestore.current) return;
    const taskId = initialTranscriptTaskId.current;
    const timer = window.setTimeout(() => {
      if (attemptedTranscriptRestore.current || analysisController.current) return;
      void transcribeRef.current(taskId);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [sourceLoading, inputError, analysisLoading]);

  async function saveManualEdit() {
    setSavedAnalysis(analysis);
    persist({ analysisByFrame: { ...(persistedFission?.analysisByFrame ?? {}), [String(frame)]: analysis } });
    if (apiMode === 'server' && savedAnalysisTaskId) {
      try {
        await apiClient.generationTasks.createVersion(savedAnalysisTaskId, {
          parameters: {
            manualEdit: true,
            frameIndex: frame,
            analysis,
            editedAt: new Date().toISOString(),
          },
        });
        logOperation('content.analysis.version', 'manual-edit');
      } catch (cause) {
        showValidation(cause instanceof Error ? cause.message : '人工微调版本保存失败，请稍后重试');
        return;
      }
    }
    logOperation('content.analysis.save');
    onNotify('分析结果已保存');
  }

  const start = async () => {
    if(batchActions){batchActions.generate();return;}
    setLocalTasks(current => ({ ...current, generate: undefined }));
    if (pipelineBusy) return;
    if (!storyboard || videoDisabledReason || (apiMode === 'server' && !storyboardTaskId)) {
      showValidation(videoDisabledReason || '请先生成并确认原创分镜脚本');
      return;
    }
    if (!Number.isSafeInteger(count) || count < 1) { showValidation('裂变数量请输入正整数'); return; }
    setGenerationError('');
    setPendingReview(false);
    if (apiMode === 'server' && ((!productId && !recreationSessionId) || !videoId)) {
      const message = recreationSessionId ? '请先完成复刻资料和参考视频选择，再开始批量裂变生成' : '请先完成商品选品和视频素材选择，再开始批量裂变生成';
      setGenerationError(message);
      showValidation(message);
      return;
    }
    setRunning(true);
    startAction('正在批量裂变生成', `正在生成 ${count} 条差异化视频内容…`);
    updateAction(null, '正在准备生成参数…');
    const input: FissionInput = {
        productId: productId ?? '',
      videoId: videoId ?? '',
      count,
      analysis,
        ...(apiMode === 'server' ? { renderMode: 'ai-original' as const, recreationSessionId, analysisTaskId: transcriptTaskId ?? savedAnalysisTaskId ?? undefined, storyboardTaskId } : {}),
    };
    try {
      const generated = await generate(input);
      updateAction(null, '正在读取裂变任务…');
      let nextResults: string[];
      const submittedBatchTaskId = apiMode === 'server' ? generated[0]?.id : undefined;
      if (apiMode === 'server' && !submittedBatchTaskId) throw new Error('生成服务未返回任务，未生成任何视频');
      if (submittedBatchTaskId) { setBatchTaskId(submittedBatchTaskId); persist({ batchTaskId: submittedBatchTaskId, results: [] }); }
      if (apiMode === 'server' && generated.length > 0) {
        const task = await waitForGenerationTask(generated[0].id, 1125, (_progress, current) => { trackTask('generate', current); const measured = taskProgress(current); updateAction(measured.value, measured.label); });
        if (task.status === 'succeeded') {
          nextResults = Array.from({ length: count }, (_, index) => `裂变视频 ${index + 1} · 已完成`);
          setPendingReview(true);
          onGeneratedMaterialsChange?.();
        } else if (task.status === 'failed' || task.status === 'cancelled') {
          throw new Error(task.errorMessage || task.errorCode || 'AI 裂变生成任务失败，请到生成任务中心查看');
        } else {
          nextResults = [];
          onNotify('已提交异步生成任务，完成后请在生成任务中心查看');
        }
      } else {
        nextResults = generated.length
          ? generated.map((item) => item.title)
          : Array.from({ length: count }, (_, index) => `裂变视频 ${index + 1}`);
      }
      setResults(nextResults);
      setRunning(false);
      persist({ results: nextResults, batchTaskId: submittedBatchTaskId });
      logOperation('content.fission.generate', `${nextResults.length} results`);
      finishAction();
    } catch (cause) {
      setRunning(false);
      finishAction();
      setGenerationError(cause instanceof Error ? cause.message : '裂变生成失败，请稍后重试');
      showValidation(cause instanceof Error ? cause.message : '裂变生成失败，请稍后重试');
    }
  };

  const handleCountChange = (value: number) => {
    if (pipelineBusy) return;
    onCountChange(value);
    logOperation('content.fission.count', String(value));
  };

  const exportJsonResults = () => {
    if (apiMode === 'server' && !generatedMaterials.length) { showValidation('暂无已完成的素材可导出'); return; }
    const blob = new Blob([JSON.stringify(apiMode === 'server' ? generatedMaterials : results, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'fission-materials.json';
    anchor.click();
    const revokeObjectURL = URL.revokeObjectURL.bind(URL);
    window.setTimeout(() => revokeObjectURL(url), 1000);
    logOperation('content.export', `${generatedMaterials.length || results.length} records`);
    onNotify('JSON 数据已导出（不含视频文件）');
  };

  return <>
    {!batchActions&&<PageHeader actions={<button className="btn outline" onClick={onChangeVideo}>↔ 更换视频</button>} />}
    <section className="fission-workflow-strip" aria-label="裂变制作步骤">
      <div className="fission-workflow-intro"><span className="eyebrow">当前制作进度</span><strong>{workflowStatus}</strong><small>{activeWorkflowStep >= 0 ? `第 ${activeWorkflowStep + 1} 步 / 共 ${workflowSteps.length} 步` : '准备开始'}</small></div>
      <ol className="fission-workflow-steps">
        {workflowSteps.map((step, index) => <li key={step.label} className={`${step.done ? 'done' : ''} ${step.active ? 'active' : ''}`}><button type="button" onClick={() => scrollToSection(index < 2 ? '.fission-input-column' : index === 2 ? '.fission-storyboard-anchor' : '.fission-output-column')}><span>{step.done ? '✓' : index + 1}</span><b>{step.label}</b></button>{index < workflowSteps.length - 1 && <i aria-hidden="true" />}</li>)}
      </ol>
    </section>
    <div className="fission-layout fission-workspace">
      <div className="fission-input-column">
        <details className="fission-visual-adjustment" open={!transcript || analysisLoading || stagePending('analysis') || stageTasks('analysis').some(t=>['queued','running'].includes(t.status))}>
          <summary>原视频画面分析与微调</summary>
        <FissionAnalysis frame={frame} analysis={analysis} frames={analysisFrames} visualEvidence={visualEvidence} metadataOnly={apiMode === 'server' && !visualSourceAvailable && !visualEvidence} sourceMaterial={sourceMaterial} sourceLoading={sourceLoading} selectedVideoCount={selectedVideoCount} activity={<><OperationProgress active={sourceLoading} title="正在加载原视频素材" />{stageActivity('analysis', analysisLoading)}<OperationProgress active={Boolean(savingAnalysis)} title={savingAnalysis} /></>} status={batchActions && stageTasks('analysis').length ? '' : analysisStatus} error={inputError || analysisError} disabled={Boolean(inputError) || sourceLoading || pipelineBusy} setFrame={(v) => { setFrame(v); logOperation('content.frame.switch', String(v + 1)); }} setAnalysis={(draft) => setAnalysis((current) => ({ ...current, ...draft }))} analysisLoading={analysisLoading || stageRunning('analysis')} onAnalyze={() => void runFrameAnalysis(resumeAnalysis ? savedAnalysisTaskId ?? undefined : undefined)} onCancel={() => { setAnalysis(savedAnalysis); logOperation('content.analysis.cancel'); onNotify('分析修改已取消'); }} onSave={() => void runSave('正在保存画面分析微调', saveManualEdit)} />
        </details>
        {apiMode === 'server' && <FissionPipelinePanel logicSteps={logicSteps.length ? logicSteps : methodLogicSteps(creativeMethod)} frames={speechFrames} activity={stageActivity('transcript', transcriptLoading)} transcript={transcript} matches={shotMatches} busy={pipelineBusy} analyzing={transcriptLoading || stageRunning('transcript')} status={transcriptStatus} analysisError={transcriptError} resume={resumeTranscript} retry={retryTranscript} disabled={Boolean(inputError) || sourceLoading || !visualSourceAvailable} onAnalyze={() => void runFrameAnalysis(resumeTranscript || retryTranscript ? transcriptTaskId : undefined, true, retryTranscript)} reviewPanel={transcriptReview && speechAnalysisTaskId ? <TranscriptReviewPanel matches={shotMatches} frames={speechFrames} key={`${speechAnalysisTaskId}:${transcriptReview.revision ?? transcriptReview.analysisVersionId}`} taskId={speechAnalysisTaskId} review={transcriptReview} sourceUrl={sourceMaterial?.sourceUrl} busy={pipelineBusy} onDirtyChange={setTranscriptDirty} onConfirmed={review => {
          setTranscriptReview(review); setTranscript(review.transcript); setTranscriptDirty(false);
          setStoryboard(false); setVideoReady(false); setStoryboardTaskId(undefined); setStoryboardOutput(undefined);
          setProductVideoTaskId(undefined); setBatchTaskId(undefined); setResults([]); setPendingReview(false);
          persist({ storyboard: false, generatedVideoReady: false, storyboardTaskId: undefined, storyboardOutput: undefined, productVideoTaskId: undefined, batchTaskId: undefined, results: [] });
          onNotify('核查文字已保存，请使用最新文字重新生成分镜');
        }} /> : undefined} />}
        {apiMode === 'server' && <OriginalCreativePanel onDirtyChange={setProductDirty} productId={productId} recreationSessionId={recreationSessionId} method={creativeMethod} busy={pipelineBusy} onReady={setOriginalReady} onProductSaved={() => {
          setStoryboard(false); setVideoReady(false); setStoryboardOutput(undefined); setStoryboardTaskId(undefined); setProductVideoTaskId(undefined); setBatchTaskId(undefined); setResults([]); setPendingReview(false);
          persist({ storyboard: false, generatedVideoReady: false, storyboardOutput: undefined, storyboardTaskId: undefined, productVideoTaskId: undefined, batchTaskId: undefined, results: [] });
        }} />}
         <div className="fission-storyboard-anchor"><FissionTasks activity={stageActivity('storyboard', storyboardLoading)} aiOriginal={apiMode === 'server'} storyboard={storyboard} disabled={sourceLoading || analysisBusy || running} storyboardDisabledReason={storyboardDisabledReason || inputError} storyboardLoading={storyboardLoading || stageRunning('storyboard')} error={stepError} storyboardDetail={storyboardDetail} targetCount={apiMode === 'server' ? count : 1} onCountChange={handleCountChange} onStoryboard={generateStoryboard} onBlocked={showValidation} onStoryboardSave={batchActions?.saveStoryboard ?? (apiMode === 'server' ? saveStoryboardEdit : undefined)} onStoryboardConfirm={batchActions?.confirmStoryboard} storyboardConfirmed={batchActions?.storyboardConfirmed} /></div>
      </div>

      <div className="fission-output-column">
        <FissionConfig activity={stageActivity('generate', running)} aiOriginal={apiMode === 'server'} count={count} advanced={advanced} sourceRemix={apiMode === 'server'} running={running || stageRunning('generate')} disabled={pipelineBusy} disabledReason={inputError || videoDisabledReason || (!storyboard ? '请先生成并确认原创分镜脚本' : '')} error={generationError} onRetry={start} onCount={handleCountChange} onAdvanced={() => { setAdvanced(!advanced); persist({ advancedOpen: !advanced }); logOperation('content.fission.advanced', String(!advanced)); }} onStart={start} onBlocked={showValidation} />

        <FissionResults results={results} serverMode={apiMode === 'server'} generatedMaterials={generatedMaterials} onExportJson={exportJsonResults} onNotify={onNotify} onPush={onPushToAdflow} />
      </div>
    </div>
    <div className="fission-next-dock" role="status">
      <div><span className="eyebrow">当前进度与下一步</span><strong>{workflowStatus}</strong><p>{pipelineBusy ? '页面会保留已完成的结果，处理结束后可继续下一步。' : results.length || generatedMaterials.length ? '可以播放、下载或导出本次生成结果。' : storyboard ? '请检查分镜脚本，确认后再开始批量生成。' : '完成左侧素材核对后，继续生成 AI 分镜脚本。'}</p></div>
      <div className="fission-next-actions"><button type="button" className="btn outline" onClick={() => scrollToSection(activeWorkflowStep < 2 ? '.fission-input-column' : '.fission-output-column')}>查看当前步骤</button>{!storyboard && <button type="button" className="btn primary" disabled={pipelineBusy} onClick={() => scrollToSection('.fission-storyboard-anchor')}>查看分镜步骤</button>}{storyboard && !results.length && !generatedMaterials.length && <button type="button" className="btn primary" disabled={pipelineBusy || Boolean(videoDisabledReason)} onClick={() => scrollToSection('.fission-output-column')}>查看生成设置</button>}</div>
    </div>
    <FissionValidationModal message={validationMessage} onClose={() => setValidationMessage('')} />
  </>;
}
