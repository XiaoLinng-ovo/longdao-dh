import { useState, type ReactNode } from 'react';
import { logOperation } from '../../services/operation-log';
import { apiClient } from '../../services/api-client';
import type { FissionAsset, FissionInput } from '../../features/workspace/types';
import type { AnalysisDraft, PersistedFission } from '../../app/types';
import { FissionResults } from './FissionResults';
import { FissionAnalysis } from './FissionAnalysis';
import { FissionTasks } from './FissionTasks';
import { FissionConfig } from './FissionConfig';

type ContentFissionPageProps = {
  count: number;
  approved: boolean;
  persistedFission?: PersistedFission;
  productId?: string;
  videoId?: string;
  generate?: (input: FissionInput) => Promise<FissionAsset[]>;
  onFissionChange?: (fission: PersistedFission) => void;
  onCountChange: (count: number) => void;
  onApprovedChange: (approved: boolean) => void;
  onNotify: (message: string) => void;
  onPushToAdflow: () => void;
  onChangeVideo?: () => void;
};

function PageHeader({ actions }: { actions?: ReactNode }) {
  return <div className="page-header">
    <div><span className="eyebrow">03 · 裂变短视频</span><h2>让一条内容变成一组增长素材</h2><p>单帧分析、AI 分镜与视频裂变协同生成商品专属内容</p></div>
    <div className="page-actions">{actions}</div>
  </div>;
}

export function ContentFissionPage({ count, approved, persistedFission, productId, videoId, generate = apiClient.content.generate, onFissionChange, onCountChange, onApprovedChange, onNotify, onPushToAdflow, onChangeVideo }: ContentFissionPageProps) {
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

  const start = async () => {
    if (!storyboard || !videoReady) {
      onNotify('请先生成分镜脚本和商品视频');
      return;
    }
    setGenerationError('');
    setRunning(true);
    const input: FissionInput = {
      productId: productId ?? 'p1',
      videoId: videoId ?? 'v1',
      count,
      analysis,
    };
    try {
      const [generated] = await Promise.all([
        generate(input),
        new Promise<void>((resolve) => window.setTimeout(resolve, 900)),
      ]);
      setRunning(false);
      const nextResults = generated.length
        ? generated.map((item) => item.title)
        : Array.from({ length: count }, (_, index) => `裂变视频 ${index + 1}`);
      setResults(nextResults);
      persist({ results: nextResults });
      logOperation('content.fission.generate', `${nextResults.length} results`);
    } catch (cause) {
      setRunning(false);
      setGenerationError(cause instanceof Error ? cause.message : '裂变生成失败，请稍后重试');
      onNotify(cause instanceof Error ? cause.message : '裂变生成失败，请稍后重试');
    }
  };

  return <>
    <PageHeader actions={<button className="btn outline" onClick={onChangeVideo}>↔ 更换视频</button>} />
    <div className="fission-layout">
      <div>
        <FissionAnalysis frame={frame} analysis={analysis} persistedFission={persistedFission} setFrame={(v) => { const draft = persistedFission?.analysisByFrame?.[String(v)]; const next = nextAnalysis(draft); setFrame(v); setAnalysis(next); setSavedAnalysis(next); logOperation('content.frame.switch', String(v + 1)); }} setAnalysis={(draft) => setAnalysis((current) => ({ ...current, ...draft }))} setSavedAnalysis={setSavedAnalysis} persist={persist} onCancel={() => { setAnalysis(savedAnalysis); logOperation('content.analysis.cancel'); onNotify('分析修改已取消'); }} onSave={() => { setSavedAnalysis(analysis); persist({}); logOperation('content.analysis.save'); onNotify('分析结果已保存'); }} />
        <FissionTasks storyboard={storyboard} videoReady={videoReady} onStoryboard={() => { setStoryboard(true); persist({ storyboard: true, storyboardVersion: (persistedFission?.storyboardVersion ?? 0) + 1 }); logOperation('content.storyboard.generate'); }} onVideo={() => { setVideoReady(true); persist({ generatedVideoReady: true, generatedVideoVersion: (persistedFission?.generatedVideoVersion ?? 0) + 1 }); logOperation('content.video.generate'); }} />
      </div>

      <div>
        <FissionConfig count={count} advanced={advanced} running={running} disabled={!storyboard || !videoReady} error={generationError} onRetry={start} onCount={(v) => { onCountChange(v); logOperation('content.fission.count', String(v)); }} onAdvanced={() => { setAdvanced(!advanced); persist({ advancedOpen: !advanced }); logOperation('content.fission.advanced', String(!advanced)); }} onStart={start} />

        <FissionResults results={results} approved={approved} onApprove={() => onApprovedChange(true)} onExport={() => { logOperation('content.export', `${results.length} results`); onNotify(`已批量导出 ${results.length} 条视频`); }} onPush={() => { if (!approved) { onNotify('请先审核通过'); return; } onPushToAdflow(); }} />
      </div>
    </div>
  </>;
}
