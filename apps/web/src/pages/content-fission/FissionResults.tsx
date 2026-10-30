import { OperationProgress } from '../../components/OperationProgress';
import { advertisingEnabled } from '../../app/module-visibility';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Download, FileJson, FileSpreadsheet, Settings2, X } from 'lucide-react';
import { Card } from '../../components/ui';
import type { VideoMaterial } from '../../features/workspace/types';
import { createMaterialsExcel, createVideoZip, isDownloadableVideo, materialVideoFileName, saveExport } from '../../services/fission-export';
import { logOperation } from '../../services/operation-log';
import { saveAssetToResourceCenter } from '../../services/asset-resource-api';

type Props = {
  results: string[]; serverMode?: boolean;
  generatedMaterials?: VideoMaterial[]; onExportJson(): void;
  onPush(): void; onNotify?(message: string): void;
};

function ResultVideo({ sourceUrl, title }: { sourceUrl: string; title: string }) {
  // List polling renews signed URLs; keep the current file loaded during playback.
  const [playbackUrl, setPlaybackUrl] = useState(sourceUrl);
  const resume = useRef<{ time: number; paused: boolean } | null>(null);
  return <video controls playsInline preload="metadata" src={playbackUrl} aria-label={title}
    style={{ width: '100%', aspectRatio: '9 / 16', maxHeight: 260, objectFit: 'contain', background: '#111' }}
    onError={(event) => {
      if (playbackUrl === sourceUrl) return;
      resume.current = { time: event.currentTarget.currentTime, paused: event.currentTarget.paused };
      setPlaybackUrl(sourceUrl);
    }}
    onLoadedMetadata={(event) => {
      const previous = resume.current;
      if (!previous) return;
      resume.current = null;
      const player = event.currentTarget;
      player.currentTime = Math.min(previous.time, Number.isFinite(player.duration) ? player.duration : previous.time);
      if (!previous.paused) void player.play().catch(() => undefined);
    }} />;
}

export function FissionResults({ results, serverMode = false, generatedMaterials = [], onExportJson, onPush, onNotify }: Props) {
  const [downloading, setDownloading] = useState<string | null>(null);
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [exporting, setExporting] = useState<'zip' | 'excel' | null>(null);
  const [exportStatus, setExportStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [resourceSavingId, setResourceSavingId] = useState<string | null>(null);
  const [resourceSavedIds, setResourceSavedIds] = useState<Set<string>>(() => new Set());
  const exportController = useRef<AbortController | null>(null);
  useEffect(() => () => exportController.current?.abort(), []);
  const isUsable = isDownloadableVideo;
  const exportMaterials = async (format: 'zip' | 'excel') => {
    if (exportController.current || downloading) return;
    const controller = new AbortController();
    exportController.current = controller;
    setExporting(format);
    setExportProgress(null);
    setExportStatus({ text: format === 'zip' ? '正在准备视频打包…' : '正在整理素材表…' });
    try {
      let message: string;
      if (format === 'zip') {
        const archive = await createVideoZip([...generatedMaterials], { signal: controller.signal, onProgress: (completed, total) => {
          setExportStatus({ text: `正在下载视频 ${completed}/${total}，完成后打包 ZIP…` });
          setExportProgress(total > 0 ? completed / total * 100 : null);
        } });
        controller.signal.throwIfAborted();
        saveExport(archive.blob, '裂变视频.zip');
        message = archive.failed ? `已打包 ${archive.downloaded} 条视频，${archive.failed} 条未能下载，详见 ZIP 内的下载失败清单。` : `已打包 ${archive.downloaded} 条视频，解压 ZIP 后即可使用。`;
      } else {
        const blob = await createMaterialsExcel([...generatedMaterials], results);
        controller.signal.throwIfAborted();
        saveExport(blob, '视频素材表.xlsx');
        message = 'Excel 素材表已导出';
      }
      setExportStatus({ text: message });
      onNotify?.(message);
      logOperation(`content.export.${format}`, `${generatedMaterials.length || results.length} records`);
    } catch (error) {
      const message = controller.signal.aborted ? '已取消导出' : error instanceof Error ? error.message : '导出失败，请稍后重试';
      setExportStatus({ text: message, error: !controller.signal.aborted });
      onNotify?.(message);
    } finally {
      exportController.current = null;
      setExporting(null);
    }
  };
  const download = async (item: VideoMaterial) => {
    if (!isUsable(item) || !item.sourceUrl || downloading || exportController.current) return;
    setDownloading(item.id);
    try {
      const response = await fetch(item.sourceUrl);
      if (!response.ok) throw new Error('视频文件下载失败，请刷新素材链接后重试');
      const blob = await response.blob();
      saveExport(blob, materialVideoFileName(item, generatedMaterials.findIndex((entry) => entry.id === item.id)));
    } catch (error) {
      onNotify?.(error instanceof Error ? error.message : '下载失败');
    } finally { setDownloading(null); }
  };
  const saveToResourceCenter = async (item: VideoMaterial) => {
    if (!item.assetId || resourceSavingId || resourceSavedIds.has(item.id)) return;
    setResourceSavingId(item.id);
    try {
      await saveAssetToResourceCenter(item.assetId, item.title);
      setResourceSavedIds(current => new Set(current).add(item.id));
      onNotify?.('视频已保存到资源中心');
    } catch (error) { onNotify?.(error instanceof Error ? error.message : '保存视频失败'); }
    finally { setResourceSavingId(null); }
  };
  if (!results.length && !generatedMaterials.length) return null;
  return <Card title="裂变生成结果" className="mt fission-results">
    <div className="result-toolbar">
      <button className="btn primary small" onClick={() => void exportMaterials('zip')} disabled={!generatedMaterials.some(isUsable) || Boolean(exporting) || Boolean(downloading)} data-testid="content.export.zip"><Download size={16} aria-hidden="true" />{exporting === 'zip' ? '正在打包…' : '批量下载视频'}</button>
      <button className="btn outline small" onClick={() => void exportMaterials('excel')} disabled={Boolean(exporting) || Boolean(downloading)} data-testid="content.export"><FileSpreadsheet size={16} aria-hidden="true" />{exporting === 'excel' ? '导出中…' : '导出素材表'}</button>
      <details className="fission-export-advanced">
        <summary className="btn outline small"><Settings2 size={16} aria-hidden="true" />高级功能<ChevronDown size={14} aria-hidden="true" /></summary>
        <div className="fission-export-menu"><button className="btn outline small" onClick={onExportJson} disabled={Boolean(exporting) || (serverMode && !generatedMaterials.length)} data-testid="content.export.json"><FileJson size={16} aria-hidden="true" />JSON 数据导出</button></div>
      </details>
      {exporting === 'zip' && <button className="btn outline small" onClick={() => exportController.current?.abort()} aria-label="取消批量下载"><X size={16} aria-hidden="true" />取消下载</button>}
      {advertisingEnabled && <button className="btn primary small" onClick={onPush} disabled={serverMode && !generatedMaterials.some(isUsable)}>推送投流</button>}
    </div>
    <OperationProgress active={Boolean(exporting || downloading || resourceSavingId)} title={exporting === 'zip' ? '正在打包视频' : exporting === 'excel' ? '正在导出素材表' : downloading ? '正在下载视频' : '正在保存到资源中心'} value={exporting === 'zip' ? exportProgress : null} detail={exporting ? exportStatus?.text : undefined} />
    {exportStatus && !exporting && <p className={exportStatus.error ? 'form-error' : 'fission-export-status'} role={exportStatus.error ? 'alert' : 'status'}>{exportStatus.text}</p>}
    <div className="result-grid">{generatedMaterials.length ? generatedMaterials.map((item) => <div className="result-card condensed" key={item.id}>
      {isUsable(item) ? <ResultVideo key={item.assetId} sourceUrl={item.sourceUrl!} title={item.title} /> : <div className="result-cover">预览文件暂不可用</div>}
      <b>{item.title}</b><small>{item.durationSeconds} 秒</small>
      {item.publishCopy || item.spokenScript || item.scriptHooks?.length ? <p className="result-copy">{item.publishCopy || item.spokenScript || item.scriptHooks?.join(' / ')}</p> : null}
      <div className="result-card-actions"><button className="btn outline small" disabled={!isUsable(item) || Boolean(downloading) || Boolean(exporting)} onClick={() => void download(item)}>{downloading === item.id ? '下载中...' : '下载视频'}</button>
      {serverMode && <button className="btn outline small" disabled={!item.assetId || Boolean(downloading) || Boolean(exporting) || resourceSavingId === item.id || resourceSavedIds.has(item.id)} onClick={() => void saveToResourceCenter(item)}>{resourceSavingId === item.id ? '保存中…' : resourceSavedIds.has(item.id) ? '已保存到资源中心' : '保存到资源中心'}</button>}</div>
    </div>) : results.map((item) => <div className="result-card" key={item}><b>{item}</b><small>{serverMode ? '等待服务端素材回填' : '演示素材'}</small></div>)}</div>
  </Card>;
}
