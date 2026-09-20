import { Card } from '../../components/ui';
import type { AnalysisDraft, PersistedFission } from '../../app/types';

type Props = {
  frame: number;
  analysis: AnalysisDraft;
  persistedFission?: PersistedFission;
  setFrame: (frame: number) => void;
  setAnalysis: (draft: Partial<AnalysisDraft>) => void;
  setSavedAnalysis: (value: AnalysisDraft) => void;
  persist: (next: Partial<PersistedFission>) => void;
  analysisLoading?: boolean;
  onAnalyze?: () => void;
  onSave: () => void;
  onCancel: () => void;
};

export function FissionAnalysis({ frame, analysis, persistedFission, setFrame, setAnalysis, setSavedAnalysis, persist, analysisLoading = false, onAnalyze, onSave, onCancel }: Props) {
  return <Card title="源视频单帧分析" subtitle="AI 自动拆解 · 可人工微调">
    <div className="frame-strip">{[0, 1, 2, 3].map((item) => <button key={item} className={frame === item ? 'active' : ''} onClick={() => { const next = persistedFission?.analysisByFrame?.[String(item)]; setFrame(item); }} data-testid="content.frame.switch"><span>{item + 1}</span>关键帧 {item + 1}</button>)}</div>
    <div className="analysis-grid">
      <div className="analysis-preview"><span>画面 {frame + 1}</span></div>
      <div className="analysis-fields">
        <label>场景类型<input value={analysis.scene} onChange={(e) => setAnalysis({ scene: e.target.value })} data-testid="content.analysis.scene" /></label>
        <label>人物特征<input value={analysis.person} onChange={(e) => setAnalysis({ person: e.target.value })} data-testid="content.analysis.person" /></label>
        <label>产品展示<input value={analysis.product} onChange={(e) => setAnalysis({ product: e.target.value })} data-testid="content.analysis.product" /></label>
        <label>情绪基调<input value={analysis.mood} onChange={(e) => setAnalysis({ mood: e.target.value })} data-testid="content.analysis.mood" /></label>
        <label>文案钩子<input value={analysis.hook} onChange={(e) => setAnalysis({ hook: e.target.value })} data-testid="content.analysis.edit" /></label>
        <label>裂变方向<textarea value={analysis.direction} onChange={(e) => setAnalysis({ direction: e.target.value })} data-testid="content.analysis.direction" /></label>
      </div>
    </div>
    <div className="analysis-actions">
      {onAnalyze ? <button className="btn outline" disabled={analysisLoading} onClick={onAnalyze} data-testid="content.frame.analyze">{analysisLoading ? 'AI 分析中…' : '✦ AI 单帧分析'}</button> : null}
      <button className="btn outline" onClick={onCancel}>取消</button>
      <button className="btn primary" onClick={onSave}>保存微调</button>
    </div>
  </Card>;
}
