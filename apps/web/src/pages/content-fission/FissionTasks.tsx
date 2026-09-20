import { Card, Status } from '../../components/ui';

export type StoryboardShot = {
  index?: number;
  timeRange?: string;
  visual?: string;
  subtitle?: string;
  voiceover?: string;
  camera?: string;
  transition?: string;
};

export type StoryboardDetail = {
  title?: string;
  durationSeconds?: number;
  shots?: StoryboardShot[];
  musicSuggestion?: string;
  publishCopy?: string;
};

type Props = {
  storyboard: boolean;
  videoReady: boolean;
  storyboardLoading?: boolean;
  videoLoading?: boolean;
  error?: string;
  storyboardDetail?: StoryboardDetail | null;
  onStoryboard: () => void;
  onVideo: () => void;
};

function shotLine(shot: StoryboardShot, index: number) {
  const head = shot.timeRange?.trim() || `${index + 1}`;
  const visual = shot.visual?.trim() || '待补充画面';
  const voice = shot.voiceover?.trim();
  return `${head} · ${visual}${voice ? ` ｜ 口播：${voice}` : ''}`;
}

export function FissionTasks({ storyboard, videoReady, storyboardLoading = false, videoLoading = false, error = '', storyboardDetail = null, onStoryboard, onVideo }: Props) {
  const storyboardBusy = storyboardLoading;
  const videoBusy = videoLoading;
  const shots = storyboardDetail?.shots ?? [];
  return <>
    <Card title="AI 分镜脚本" subtitle="根据所选商品和源视频自动仿写" className="mt">
      <div className="task-panel">
        <Status tone={storyboard ? 'green' : storyboardBusy ? 'orange' : 'orange'}>
          {storyboard ? '已生成' : storyboardBusy ? '生成中…' : '待生成'}
        </Status>
        {storyboard && storyboardDetail ? (
          <div className="storyboard-detail" data-testid="content.storyboard.detail">
            <p className="storyboard-headline">
              {storyboardDetail.title ?? '商品专属分镜脚本'}
              {storyboardDetail.durationSeconds ? ` · ${storyboardDetail.durationSeconds}s` : ''}
            </p>
            {shots.length > 0 ? (
              <ol className="storyboard-shots">
                {shots.map((shot, index) => <li key={`${shot.index ?? index}-${shot.timeRange ?? ''}`}>{shotLine(shot, index)}</li>)}
              </ol>
            ) : null}
            {storyboardDetail.musicSuggestion ? <small>背景音乐：{storyboardDetail.musicSuggestion}</small> : null}
            {storyboardDetail.publishCopy ? <small>发布文案：{storyboardDetail.publishCopy}</small> : null}
          </div>
        ) : (
          <p>{storyboard ? '开场痛点 → 产品展示 → 使用对比 → 行动引导' : '单帧分析完成后自动生成商品专属分镜脚本。'}</p>
        )}
        <button className="btn outline" disabled={storyboardBusy} onClick={onStoryboard} data-testid="content.storyboard.generate">
          {storyboardBusy ? '⏳ 生成中…' : '✦ 生成 AI 分镜脚本'}
        </button>
      </div>
    </Card>
    <Card title="生成新视频" subtitle="根据分镜脚本和素材图生成演示视频" className="mt">
      <div className="task-panel">
        <Status tone={videoReady ? 'green' : videoBusy ? 'orange' : 'gray'}>
          {videoReady ? 'v2 已就绪' : videoBusy ? '生成中…' : '待生成'}
        </Status>
        <p>{videoReady ? '商品专属演示视频已生成，可以开始裂变。' : '请先完成 AI 分镜脚本，再生成商品专属视频。'}</p>
        <button className="btn primary" disabled={!storyboard || videoBusy} onClick={onVideo} data-testid="content.video.generate">
          {videoBusy ? '⏳ 生成中…' : '▣ 生成新视频'}
        </button>
      </div>
      {error ? <div className="form-error" role="alert">{error}</div> : null}
    </Card>
  </>;
}
