import { Card, Status } from '../../components/ui';
import type { AdflowAudienceInsight } from '../../features/workspace/types';

type Props = {
  insight?: AdflowAudienceInsight;
  loading?: boolean;
  allowDemoData?: boolean;
};

const defaultInsight: AdflowAudienceInsight = {
  primaryAudience: '25-30岁 · 72% 女性',
  genderRatio: 72,
  coreInterests: ['美妆护肤', '国货品牌', '生活方式'],
  activeHours: ['12:00-14:00', '20:00-23:00'],
  basis: ['静态演示策略'],
};

export function AdflowAudience({ insight, loading, allowDemoData = false }: Props) {
  const data = insight ?? (allowDemoData ? defaultInsight : undefined);
  if (!data) return <Card title="AI 人群画像分析" ><div className="empty" role="status">{loading ? '正在生成投放建议…' : '暂无人群建议'}</div></Card>;
  const toneFor = (index: number): 'red' | 'orange' | 'blue' | 'gray' => ['red', 'orange', 'blue', 'gray'][index % 4] as 'red' | 'orange' | 'blue' | 'gray';
  return <Card title="AI 人群画像分析" subtitle={loading ? '正在基于商品与素材重新生成…' : undefined}>
    <div className="audience">
      <div className="audience-ring">{data.genderRatio}%<small>女性</small></div>
      <div>
        <b>{data.primaryAudience}</b>
        <b>核心兴趣</b>
        <div className="tag-list">{data.coreInterests.map((item, index) => <Status key={item} tone={toneFor(index)}>{item}</Status>)}</div>
        <b>高活跃时段</b>
        <div className="tag-list">{data.activeHours.map((item) => <Status key={item} tone="gray">{item}</Status>)}</div>
      </div>
    </div>
  </Card>;
}
