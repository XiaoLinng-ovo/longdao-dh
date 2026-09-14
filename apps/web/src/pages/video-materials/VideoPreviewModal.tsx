import type { VideoMaterial } from '../../features/workspace/types';
export function VideoPreviewModal({ video, onClose }: { video: VideoMaterial; onClose(): void }) {
  return <div className="modal-backdrop" onClick={onClose}><div className="modal" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}><button className="modal-close" onClick={onClose} data-testid="video.preview.close">×</button><div className="preview-stage">{video.sourceUrl ? <video controls src={video.sourceUrl} data-testid="video.preview.media" /> : <><span>▶</span><p>演示预览（暂无媒体来源）</p></>}</div><h3>{video.title}</h3><p>{video.creatorName} · {video.platform} · {video.views.toLocaleString()} 播放</p><button className="btn primary" onClick={onClose}>关闭预览</button></div></div>;
}
