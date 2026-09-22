import { useState, type ReactNode } from 'react';
import { logOperation } from '../../services/operation-log';
import { useOptionalPlatformState } from '../../app/usePlatformState';
import { apiClient, apiMode } from '../../services/api-client';
import type { FissionAsset, FissionInput } from '../../features/workspace/types';
import type { AnalysisDraft, PersistedFission } from '../../app/types';
import type { VideoMaterial } from '../../features/workspace/types';
import { FissionResults } from './FissionResults';
import { FissionAnalysis } from './FissionAnalysis';
import { FissionTasks, type StoryboardDetail, type StoryboardShot } from './FissionTasks';
import { FissionConfig } from './FissionConfig';

type ContentFissionPageProps = {
  count: number;
  approved: boolean;
  persistedFission?: PersistedFission;
  productId?: string;
  videoId?: string;
  generate?: (input: FissionInput) => Promise<FissionAsset[]>;
  generatedMaterials?: VideoMaterial[];
  onGeneratedMaterialsChange?: () => void;
  onOpenReview?: () => void;
  onFissionChange?: (fission: PersistedFission) => void;
  onCountChange: (count: number) => void;
  onApprovedChange: (approved: boolean) => void;
  onNotify: (message: string) => void;
  startAction?: (title: string, detail?: string) => void;
  finishAction?: () => void;
  updateAction?: (progress: number, detail?: string) => void;
  onPushToAdflow: () => void;
  onChangeVideo?: () => void;
};


async function waitForGenerationTask(taskId: string, attempts = 5) {
  let last = await apiClient.generationTasks.get(taskId);
  for (let index = 0; index < attempts && last.status !== 'succeeded' && last.status !== 'failed'; index += 1) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 800));
    last = await apiClient.generationTasks.get(taskId);
  }
  return last;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function structuredOutput(parameters: Record<string, unknown> | undefined): Record<string, unknown> | null {
  const record = asRecord(parameters);
  return asRecord(record?.aiStructuredOutput);
}

function normalizeStoryboard(value: unknown): StoryboardDetail | null {
  const raw = asRecord(value);
  if (!raw) return null;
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
    }));
  const detail: StoryboardDetail = {
    title: asText(raw.title),
    durationSeconds: typeof raw.durationSeconds === 'number' ? raw.durationSeconds : undefined,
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
  try {
    const versions = await apiClient.generationTasks.versions(taskId);
    return structuredOutput(versions[0]?.parameters);
  } catch {
    return null;
  }
}function PageHeader({ actions }: { actions?: ReactNode }) {
  return <div className="page-header">
    <div><span className="eyebrow">裂变短视频</span><h2>让一条内容变成一组增长素材</h2><p>单帧分析、AI 分镜与视频裂变协同生成商品专属内容</p></div>
    <div className="page-actions">{actions}</div>
  </div>;
}

export function ContentFissionPage({ count, approved, persistedFission, productId, videoId, generate = apiClient.content.generate, generatedMaterials = [], onGeneratedMaterialsChange, onOpenReview, onFissionChange, onCountChange, onApprovedChange, onNotify, startAction: startActionProp, finishAction: finishActionProp, updateAction: updateActionProp, onPushToAdflow, onChangeVideo }: ContentFissionPageProps) {
  const platformState = useOptionalPlatformState();
  const startAction = startActionProp ?? platformState?.startAction ?? (() => undefined);
  const finishAction = finishActionProp ?? platformState?.finishAction ?? (() => undefined);
  const updateAction = updateActionProp ?? platformState?.updateAction ?? (() => undefined);
  const [running, setRunning] = useState(false);
  const [generationError, setGenerationError] = useState('');
  const [storyboard, setStoryboard] = useState(persistedFission?.storyboard ?? false);
  const [videoReady, setVideoReady] = useState(persistedFission?.generatedVideoReady ?? false);
  const [advanced, setAdvanced] = useState(persistedFission?.advancedOpen ?? false);
  const [frame, setFrame] = useState(persistedFission?.frameIndex ?? 0);
  const nextAnalysis = (draft?: Partial<AnalysisDraft>): AnalysisDraft => ({ scene: '居家生活', person: '25-30岁女性', product: '主推商品特写', mood: '真实可信', hook: '真实场景开箱，突出使用前后对比', audience: '25-30岁女性', direction: '测评对比', reason: '真实场景开箱', ...(draft ?? {}) });
  const initialAnalysis = nextAnalysis(persistedFission?.analysisByFrame?.[String(persistedFission.frameIndex ?? 0)]);
  const [analysis, setAnalysis] = useState<AnalysisDraft>(initialAnalysis);
  const [savedAnalysis, setSavedAnalysis] = useState<AnalysisDraft>(initialAnalysis);
  const [results, setResults] = useState<string[]>(persistedFission?.results ?? []);
  const [pendingReview, setPendingReview] = useState(false);
  const [storyboardLoading, setStoryboardLoading] = useState(false);
  const [videoLoading, setVideoLoading] = useState(false);
  const [stepError, setStepError] = useState('');
  const [storyboardDetail, setStoryboardDetail] = useState<StoryboardDetail | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [savedAnalysisTaskId, setSavedAnalysisTaskId] = useState<string | null>(null);

  const persist = (next: Partial<PersistedFission>) => onFissionChange?.({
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

  const runGenerationStep = async (kind: 'storyboard' | 'product-video') => {
    setStepError('');
    const actionTitle = kind === 'storyboard' ? '正在生成 AI 分镜脚本' : '正在生成商品专属视频';
    startAction(actionTitle, kind === 'storyboard' ? '正在拆解镜头节奏与文案结构…' : '正在根据分镜脚本合成演示视频…');
    if (kind === 'storyboard') setStoryboardLoading(true); else setVideoLoading(true);
    if (apiMode !== 'server') {
      // 演示模式下先把工作流推进到下一步，让连续点击和键盘操作不会被异步演示延迟阻断；
      // 遮罩层会持续展示到模拟处理完成，期间按钮仍保持“生成中”状态。
      if (kind === 'storyboard') setStoryboard(true); else setVideoReady(true);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 700));
      updateAction(88, '正在整理生成结果…');
      if (kind === 'storyboard') {
        persist({ storyboard: true, storyboardVersion: (persistedFission?.storyboardVersion ?? 0) + 1 });
        logOperation('content.storyboard.generate');
      } else {
        persist({ generatedVideoReady: true, generatedVideoVersion: (persistedFission?.generatedVideoVersion ?? 0) + 1 });
        logOperation('content.video.generate');
      }
      if (kind === 'storyboard') setStoryboardLoading(false); else setVideoLoading(false);
      finishAction();
      return;
    }
    updateAction(24, '正在提交 AI 生成任务…');
    if (!productId || !videoId) {
      const message = '请先完成商品选品和视频素材选择，再执行 AI 生成';
      setStepError(message);
      onNotify(message);
      if (kind === 'storyboard') setStoryboardLoading(false); else setVideoLoading(false);
      finishAction();
      return;
    }
    try {
      const task = await apiClient.generationTasks.create({
        type: kind,
        productId,
        videoId,
        parameters: { analysis, frameIndex: frame, source: 'content-fission', ...(kind === 'storyboard' && savedAnalysisTaskId ? { analysisTaskId: savedAnalysisTaskId } : {}) },
        async: true,
      });
      updateAction(42, '任务已提交，正在处理素材…');
      const finished = await waitForGenerationTask(task.id, 30);
      updateAction(78, '正在整理生成结果…');
      if (finished.status === 'failed') {
        const detail = finished.errorMessage ?? finished.errorCode;
        throw new Error(detail ? `生成失败：${detail}` : (kind === 'storyboard' ? 'AI 分镜脚本生成失败，请到生成任务中心查看' : '商品视频生成失败，请到生成任务中心查看'));
      }
      if (finished.status === 'succeeded') {
        if (kind === 'storyboard') {
          const output = await loadLatestStructuredOutput(finished.id);
          const detail = normalizeStoryboard(output);
          setStoryboardDetail(detail);
          setStoryboard(true);
          persist({ storyboard: true, storyboardVersion: (persistedFission?.storyboardVersion ?? 0) + 1 });
          logOperation('content.storyboard.generate', detail ? (detail.shots?.length ?? 0) + ' shots' : 'no structured output');
          onNotify(detail ? 'AI 分镜脚本已生成' : 'AI 分镜脚本已生成，但未返回结构化内容，请到生成任务中心查看');
        } else {
          setVideoReady(true);
          persist({ generatedVideoReady: true, generatedVideoVersion: (persistedFission?.generatedVideoVersion ?? 0) + 1 });
          logOperation('content.video.generate');
          onGeneratedMaterialsChange?.();
          onNotify('商品演示视频已生成');
        }
      } else {
        onNotify(kind === 'storyboard' ? '分镜脚本生成中，请稍后到生成任务中心查看' : '商品视频生成中，请稍后到生成任务中心查看');
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '生成任务提交失败';
      setStepError(message);
      onNotify(message);
    } finally {
      if (kind === 'storyboard') setStoryboardLoading(false); else setVideoLoading(false);
      finishAction();
    }
  };

  const runFrameAnalysis = async () => {
    setStepError('');
    if (apiMode !== 'server') {
      onNotify('演示模式下未接入真实大模型，请配置服务端模型后再执行单帧分析');
      return;
    }
    if (!videoId) {
      const message = '请先选择源视频素材，再执行单帧分析';
      setStepError(message);
      onNotify(message);
      return;
    }
    setAnalysisLoading(true);
    startAction('正在开始裂变分析', '正在分析视频关键帧与商品表达方向…');
    updateAction(24, '正在提交单帧分析任务…');
    try {
      const task = await apiClient.generationTasks.create({
        type: 'frame-analysis',
        productId,
        videoId,
        parameters: { analysis, frameIndex: frame, source: 'content-fission' },
        async: true,
      });
      updateAction(46, '任务已提交，正在识别画面内容…');
      const finished = await waitForGenerationTask(task.id, 30);
      updateAction(82, '正在整理分析结果…');
      if (finished.status === 'failed') {
        const detail = finished.errorMessage ?? finished.errorCode;
        throw new Error(detail ? `生成失败：${detail}` : 'AI 单帧分析失败，请到生成任务中心查看');
      }
      if (finished.status !== 'succeeded') {
        onNotify('单帧分析任务进行中，请稍后到生成任务中心查看');
        return;
      }
      const output = await loadLatestStructuredOutput(finished.id);
      const next = normalizeAnalysis(output, analysis);
      setAnalysis(next);
      setSavedAnalysis(next);
      setSavedAnalysisTaskId(finished.id);
      persist({ analysisByFrame: { ...(persistedFission?.analysisByFrame ?? {}), [String(frame)]: next } });
      logOperation('content.frame.analyze', output ? 'structured' : 'no structured output');
      onNotify(output ? 'AI 单帧分析已回填，可继续人工微调' : '单帧分析已完成，但未返回结构化内容，请到生成任务中心查看');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '单帧分析任务提交失败';
      setStepError(message);
      onNotify(message);
    } finally {
      setAnalysisLoading(false);
      finishAction();
    }
  };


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
        onNotify(cause instanceof Error ? cause.message : '人工微调版本保存失败，请稍后重试');
        return;
      }
    }
    logOperation('content.analysis.save');
    onNotify('分析结果已保存');
  }

  const start = async () => {
    if (!storyboard || !videoReady) {
      onNotify('请先生成分镜脚本和商品视频');
      return;
    }
    setGenerationError('');
    setPendingReview(false);
    if (apiMode === 'server' && (!productId || !videoId)) {
      const message = '请先完成商品选品和视频素材选择，再开始批量裂变生成';
      setGenerationError(message);
      onNotify(message);
      return;
    }
    setRunning(true);
    startAction('正在批量裂变生成', `正在生成 ${count} 条差异化视频内容…`);
    updateAction(18, '正在准备生成参数…');
    const input: FissionInput = {
      productId: productId ?? '',
      videoId: videoId ?? '',
      count,
      analysis,
    };
    try {
      const [generated] = await Promise.all([
        generate(input),
        new Promise<void>((resolve) => window.setTimeout(resolve, 900)),
      ]);
      updateAction(68, '正在整理裂变结果…');
      setRunning(false);
      let nextResults: string[];
      if (apiMode === 'server' && generated.length > 0) {
        const task = await waitForGenerationTask(generated[0].id, 20);
        if (task.status === 'succeeded') {
          nextResults = Array.from({ length: count }, (_, index) => `裂变视频 ${index + 1} · 已完成`);
          setPendingReview(true);
          onGeneratedMaterialsChange?.();
        } else if (task.status === 'failed') {
          throw new Error('AI 裂变生成任务失败，请到生成任务中心查看');
        } else {
          nextResults = [`裂变生成任务进行中 ${task.progress}%（${generated[0].id.slice(0, 8)}）`];
          onNotify('已提交异步生成任务，完成后请在生成任务中心查看');
        }
      } else {
        nextResults = generated.length
          ? generated.map((item) => item.title)
          : Array.from({ length: count }, (_, index) => `裂变视频 ${index + 1}`);
      }
      setResults(nextResults);
      persist({ results: nextResults });
      logOperation('content.fission.generate', `${nextResults.length} results`);
      finishAction();
    } catch (cause) {
      setRunning(false);
      finishAction();
      setGenerationError(cause instanceof Error ? cause.message : '裂变生成失败，请稍后重试');
      onNotify(cause instanceof Error ? cause.message : '裂变生成失败，请稍后重试');
    }
  };

  const hasApprovedMaterial = generatedMaterials.some((material) => material.reviewStatus === 'approved');
  const effectiveApproved = approved || (apiMode === 'server' && hasApprovedMaterial);

  return <>
    <PageHeader actions={<button className="btn outline" onClick={onChangeVideo}>↔ 更换视频</button>} />
    <div className="fission-layout">
      <div>
        <FissionAnalysis frame={frame} analysis={analysis} persistedFission={persistedFission} setFrame={(v) => { const draft = persistedFission?.analysisByFrame?.[String(v)]; const next = nextAnalysis(draft); setFrame(v); setAnalysis(next); setSavedAnalysis(next); logOperation('content.frame.switch', String(v + 1)); }} setAnalysis={(draft) => setAnalysis((current) => ({ ...current, ...draft }))} setSavedAnalysis={setSavedAnalysis} persist={persist} analysisLoading={analysisLoading} onAnalyze={runFrameAnalysis} onCancel={() => { setAnalysis(savedAnalysis); logOperation('content.analysis.cancel'); onNotify('分析修改已取消'); }} onSave={() => void saveManualEdit()} />
        <FissionTasks storyboard={storyboard} videoReady={videoReady} storyboardLoading={storyboardLoading} videoLoading={videoLoading} error={stepError} storyboardDetail={storyboardDetail} onStoryboard={() => runGenerationStep('storyboard')} onVideo={() => runGenerationStep('product-video')} />
      </div>

      <div>
        <FissionConfig count={count} advanced={advanced} running={running} disabled={!storyboard || !videoReady} error={generationError} onRetry={start} onCount={(v) => { onCountChange(v); logOperation('content.fission.count', String(v)); }} onAdvanced={() => { setAdvanced(!advanced); persist({ advancedOpen: !advanced }); logOperation('content.fission.advanced', String(!advanced)); }} onStart={start} />

        <FissionResults results={results} approved={effectiveApproved} serverPendingReview={pendingReview} generatedMaterials={generatedMaterials} onApprove={() => onApprovedChange(true)} onExport={() => { logOperation('content.export', `${results.length} results`); onNotify(`已批量导出 ${results.length} 条视频`); }} onOpenReview={onOpenReview} onPush={() => { if (!effectiveApproved) { onNotify('请先审核通过'); return; } onPushToAdflow(); }} />
      </div>
    </div>
  </>;
}
