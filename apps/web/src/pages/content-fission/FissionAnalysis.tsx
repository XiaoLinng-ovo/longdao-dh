import { OperationProgress } from '../../components/OperationProgress';
import { Card } from '../../components/ui';
import type { ReactNode } from 'react';
import type { AnalysisDraft } from '../../app/types';
import type { VideoMaterial } from '../../features/workspace/types';

export type AnalysisFramePreview = { timestampSeconds: number; url?: string };

type Props = {
  frame: number;
  analysis: AnalysisDraft;
  metadataOnly?: boolean;
  frames?: AnalysisFramePreview[];
  visualEvidence?: boolean;
  sourceMaterial?: VideoMaterial;
  sourceLoading?: boolean;
  selectedVideoCount?: number;
  status?: string;
  activity?: ReactNode;
  error?: string;
  disabled?: boolean;
  setFrame: (frame: number) => void;
  setAnalysis: (draft: Partial<AnalysisDraft>) => void;
  analysisLoading?: boolean;
  onAnalyze?: () => void;
  onSave: () => void;
  onCancel: () => void;
};

export function FissionAnalysis({ frame, analysis, metadataOnly = false, frames = [], visualEvidence = false, sourceMaterial, sourceLoading = false, selectedVideoCount = 1, status = '', activity, error = '', disabled = false, setFrame, setAnalysis, analysisLoading = false, onAnalyze, onSave, onCancel }: Props) {
  const preview = frames[frame] ?? frames[0];
  return <Card title={metadataOnly ? '源视频素材信息分析' : '原视频关键帧分析'} >
    {activity ?? <OperationProgress active={analysisLoading || sourceLoading} title="正在分析原视频画面" />}
    {status && <p className="fission-analysis-status" role="status" data-testid="content.analysis.status">{status}</p>}
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="analysis-grid">
      <section className="analysis-source" aria-label="原视频素材">
        {sourceMaterial && <div className="fission-source-summary" data-testid="content.source">
          <strong>{sourceLoading ? '正在加载源素材…' : sourceMaterial.title || '未读取到源素材'}</strong>
          <span>{sourceMaterial.creatorName || '未知达人'} · {sourceMaterial.platform}{selectedVideoCount > 1 ? ` · 本次处理首条，共选择 ${selectedVideoCount} 条` : ''}</span>
          {sourceMaterial.mediaValidated && sourceMaterial.sourceUrl && <div className="fission-original-video"><video controls preload="metadata" src={sourceMaterial.sourceUrl} aria-label="已入库原视频" /></div>}
          <div className="analysis-source-links">
            {sourceMaterial.originalSourceUrl && <a className="btn outline small" href={sourceMaterial.originalSourceUrl} target="_blank" rel="noopener noreferrer">原始视频页面</a>}
            {sourceMaterial.sourceUrl && <a className="btn outline small" href={sourceMaterial.sourceUrl} target="_blank" rel="noopener noreferrer">查看原视频</a>}
          </div>
        </div>}
      </section>
      <section className="analysis-editor" aria-label="AI 分析">
        <h4>AI 分析</h4>
        {!metadataOnly && frames.length > 0 && <div className="frame-strip">{frames.map((item, index) => <button key={index} className={frame === index ? 'active' : ''} disabled={analysisLoading} onClick={() => setFrame(index)} data-testid="content.frame.switch"><span>{index + 1}</span>{item.timestampSeconds.toFixed(1)} 秒</button>)}</div>}
        <div className="analysis-editor-layout">
          <div className={`analysis-preview${metadataOnly ? ' source-cover-preview' : ' video-frame-preview'}`}>
            {metadataOnly ? <>{sourceMaterial?.coverUrl ? <img src={sourceMaterial.coverUrl} alt="源素材封面（非视频关键帧）" /> : <span>暂无素材封面</span>}</> : preview?.url ? <img src={preview.url} alt={`原视频关键帧 ${preview.timestampSeconds.toFixed(1)} 秒`} /> : <span>{analysisLoading ? '正在抽取并分析原视频关键帧…' : visualEvidence ? '关键帧预览暂不可用' : '待抽取原视频关键帧'}</span>}
          </div>
          <div className="analysis-details">
            <fieldset className="analysis-fields" disabled={analysisLoading}>
              <label>场景类型<input value={analysis.scene} onChange={(e) => setAnalysis({ scene: e.target.value })} data-testid="content.analysis.scene" /></label>
              <label>人物特征<input value={analysis.person} onChange={(e) => setAnalysis({ person: e.target.value })} data-testid="content.analysis.person" /></label>
              <label>产品展示<input value={analysis.product} onChange={(e) => setAnalysis({ product: e.target.value })} data-testid="content.analysis.product" /></label>
              <label>情绪基调<input value={analysis.mood} onChange={(e) => setAnalysis({ mood: e.target.value })} data-testid="content.analysis.mood" /></label>
              <label>文案钩子<input value={analysis.hook} onChange={(e) => setAnalysis({ hook: e.target.value })} data-testid="content.analysis.edit" /></label>
              <label>裂变方向<textarea value={analysis.direction} onChange={(e) => setAnalysis({ direction: e.target.value })} data-testid="content.analysis.direction" /></label>
              {metadataOnly && <><label>目标人群<input value={analysis.audience} onChange={(e) => setAnalysis({ audience: e.target.value })} /></label><label>方向依据<textarea value={analysis.reason} onChange={(e) => setAnalysis({ reason: e.target.value })} /></label></>}
            </fieldset>
            <div className="analysis-actions">
              {onAnalyze ? <button className="btn outline" disabled={analysisLoading || disabled} onClick={onAnalyze} data-testid="content.frame.analyze">{analysisLoading ? 'AI 分析中…' : metadataOnly ? 'AI 素材信息分析' : '分析原视频画面'}</button> : null}
              <button className="btn outline" disabled={analysisLoading || disabled} onClick={onCancel}>取消</button>
              <button className="btn primary" disabled={analysisLoading || disabled} onClick={onSave}>保存微调</button>
              {metadataOnly && <a className="btn outline" href="/generation-tasks">生成任务中心</a>}
            </div>
          </div>
        </div>
      </section>
    </div>
  </Card>;
}
