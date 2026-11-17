import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ProductRecreationPrep } from './ProductRecreationPrep';

type Props = { recreationSessionId?: string; onSessionChange(id: string): void; onReferenceVideoUploaded(videoId: string, readyForFission: boolean): void };

export function ProductRecreationPage({ recreationSessionId, onSessionChange, onReferenceVideoUploaded }: Props) {
  return <div className="page recreation-page">
    <header className="page-header"><div><p className="eyebrow">自定义裂变 · 独立模块</p><h2>视频 / 图片复刻</h2><p>上传参考图与想要模仿的短视频，独立拆解并生成裂变内容，无需关联选品商品。</p></div>
      <div className="inline-actions"><Link className="btn outline" to="/creation-history">创作记录</Link><Link className="btn outline" to="/recreation/video-materials">从素材库选择<ArrowRight size={16} aria-hidden="true" /></Link></div>
    </header>
    <ProductRecreationPrep recreationSessionId={recreationSessionId} onSessionChange={onSessionChange} onReferenceVideoUploaded={onReferenceVideoUploaded} />
  </div>;
}
