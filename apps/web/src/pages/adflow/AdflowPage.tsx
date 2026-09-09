import { useState, type ReactNode } from 'react';
import type { WorkflowStep } from '@longdao/contracts';

type Product = { id: string; name: string };
type Video = { id: string; title: string };
type CampaignStatus = '草稿' | '投放中' | '已暂停';
export type AdflowCampaign = {
  id: string;
  name: string;
  video: string;
  budget: number;
  spend: number;
  views: number;
  conversion: number;
  roi: number;
  status: CampaignStatus;
};

export type AdflowState = {
  selectedProductIds: string[];
  selectedVideoIds: string[];
  currentStep: WorkflowStep;
  approved: boolean;
  count: number;
  campaigns: AdflowCampaign[];
};

type AdflowPageProps = {
  state: AdflowState;
  patch: (next: Partial<AdflowState>) => void;
  notify: (message: string) => void;
};

const products: Product[] = [
  { id: 'p1', name: '花知晓小雏菊腮红' },
  { id: 'p2', name: '珀莱雅双抗精华' },
  { id: 'p3', name: '蕉下防晒小黑伞' },
  { id: 'p4', name: '三顿半超即溶咖啡' },
  { id: 'p5', name: '添可智能洗地机' },
  { id: 'p6', name: '认养一头牛纯牛奶' },
];

const videos: Video[] = [
  { id: 'v1', title: '黄皮腮红怎么选？这块真的显白' },
  { id: 'v2', title: '通勤妆容五分钟搞定' },
  { id: 'v3', title: '防晒伞测评：真的能降温吗' },
  { id: 'v4', title: '一杯咖啡的三种喝法' },
  { id: 'v5', title: '双抗精华空瓶分享' },
];

function Card({ title, subtitle, children, className = '' }: { title?: string; subtitle?: string; children: ReactNode; className?: string }) {
  return <section className={`card ${className}`}>
    {title && <div className="card-header"><div><h3>{title}</h3>{subtitle && <span>{subtitle}</span>}</div></div>}
    <div className="card-body">{children}</div>
  </section>;
}

function PageHeader({ actions }: { actions?: ReactNode }) {
  return <div className="page-header">
    <div><span className="eyebrow">04 · 智能投流</span><h2>把好内容送到对的人面前</h2><p>基于商品与素材表现，自动生成受众画像、预算分配和投放策略</p></div>
    <div className="page-actions">{actions}</div>
  </div>;
}

function Stat({ label, value, trend, tone = 'red' }: { label: string; value: string; trend: string; tone?: string }) {
  return <div className="stat-card"><div className={`stat-mark ${tone}`} /><span className="stat-label">{label}</span><strong>{value}</strong><small>{trend}</small></div>;
}

function Status({ children, tone = 'gray' }: { children: ReactNode; tone?: string }) {
  return <span className={`status ${tone}`}>{children}</span>;
}

const allocation = [
  ['测评对比', 36, '#fe2c55'],
  ['种草推荐', 26, '#ff8a00'],
  ['场景种草', 20, '#2563eb'],
  ['其余素材', 18, '#00b853'],
] as const;

export function AdflowPage({ state, patch, notify }: AdflowPageProps) {
  const [budget, setBudget] = useState(50000);
  const [target, setTarget] = useState(2.5);
  const [formOpen, setFormOpen] = useState(true);
  const firstProduct = products.find((item) => item.id === state.selectedProductIds[0]) || products[0];
  const firstVideo = videos.find((item) => item.id === state.selectedVideoIds[0]) || videos[0];

  const save = () => {
    if (budget < 100) {
      notify('日预算不能低于 100 元');
      return;
    }
    if (target <= 0) {
      notify('目标 ROI 必须大于 0');
      return;
    }
    const campaign: AdflowCampaign = {
      id: `c${Date.now()}`,
      name: `${firstProduct.name} · 智能增长计划`,
      video: firstVideo.title,
      budget,
      spend: 0,
      views: 0,
      conversion: 0,
      roi: 0,
      status: '草稿',
    };
    patch({ campaigns: [...state.campaigns, campaign], currentStep: 'adflow' });
    setFormOpen(false);
    notify('投流计划已保存为草稿');
  };

  const launch = (id: string) => {
    patch({
      campaigns: state.campaigns.map((item) => item.id === id
        ? { ...item, status: '投放中', spend: Math.round(item.budget * 0.18), views: 286000, conversion: 2.8, roi: 3.2 }
        : item),
    });
  };

  const toggle = (id: string) => {
    patch({
      campaigns: state.campaigns.map((item) => item.id === id
        ? { ...item, status: item.status === '投放中' ? '已暂停' : '投放中' }
        : item),
    });
  };

  return <>
    <PageHeader actions={<Status tone="cyan">策略引擎已连接</Status>} />
    <div className="stat-grid">
      <Stat label="计划预算" value={`¥${budget.toLocaleString()}`} trend="可手动调整" />
      <Stat label="预测 ROI" value="3.20" trend="↑ 0.42 环比" tone="green" />
      <Stat label="预测曝光" value="2.86M" trend="基于素材表现" tone="blue" />
      <Stat label="目标人群" value="1.2M" trend="25-30 岁女性" tone="orange" />
    </div>

    {formOpen && <Card title="投流计划配置" subtitle="填写账户、预算与投放周期">
      <div className="form-grid">
        <label>广告账户<select><option>演示账户 · 余额 ¥100,000</option></select></label>
        <label>投放商品<select><option>{firstProduct.name}</option></select></label>
        <label>视频素材<select><option>{firstVideo.title}</option></select></label>
        <label>日预算（元）<input type="number" min="100" value={budget} onChange={(event) => setBudget(Number(event.target.value))} data-testid="campaign.budget" /></label>
        <label>目标 ROI<input type="number" min="0.1" step="0.1" value={target} onChange={(event) => setTarget(Number(event.target.value))} data-testid="campaign.roi" /></label>
        <label>投放日期<input type="date" defaultValue="2026-06-01" /></label>
      </div>
      <div className="form-actions"><button className="btn outline" onClick={() => setFormOpen(false)}>取消</button><button className="btn primary" onClick={save}>保存草稿</button></div>
    </Card>}

    <div className="dashboard-grid lower">
      <Card title="AI 人群画像分析" subtitle="基于爆款产品 + 源视频数据自动生成">
        <div className="audience">
          <div className="audience-ring">72%<small>女性</small></div>
          <div><b>核心兴趣</b><div className="tag-list"><Status tone="red">美妆护肤</Status><Status tone="orange">国货品牌</Status><Status tone="blue">生活方式</Status></div><b>高活跃时段</b><div className="tag-list"><Status tone="gray">12:00-14:00</Status><Status tone="gray">20:00-23:00</Status></div></div>
        </div>
      </Card>
      <Card title="AI 预算分配方案" subtitle="按素材预测效果自动分配">
        <div className="budget-bars">{allocation.map(([label, value, color]) => <div key={label}><span>{label}<b>¥{Math.round(budget * value / 100).toLocaleString()} ({value}%)</b></span><i style={{ width: `${value}%`, background: color }} /></div>)}</div>
        <button className="btn primary full" onClick={() => notify('预算分配已保存')}>保存预算方案</button>
      </Card>
    </div>

    <Card title="投流计划" subtitle="支持草稿编辑、投放、暂停与恢复" className="mt">
      <div className="table-wrap"><table><thead><tr><th>计划名称</th><th>关联视频</th><th>预算</th><th>消耗</th><th>曝光</th><th>ROI</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>{state.campaigns.map((campaign) => <tr key={campaign.id}>
          <td><b>{campaign.name}</b></td><td>{campaign.video}</td><td>¥{campaign.budget.toLocaleString()}</td><td>¥{campaign.spend.toLocaleString()}</td><td>{campaign.views ? `${(campaign.views / 10000).toFixed(1)}W` : '-'}</td><td>{campaign.roi || '-'}</td>
          <td><Status tone={campaign.status === '投放中' ? 'green' : campaign.status === '已暂停' ? 'orange' : 'gray'}>{campaign.status}</Status></td>
          <td>{campaign.status === '草稿'
            ? <button className="btn primary small" onClick={() => launch(campaign.id)} data-testid="campaign.launch">一键投放</button>
            : <button className="btn outline small" onClick={() => toggle(campaign.id)} data-testid="campaign.pause">{campaign.status === '投放中' ? '暂停' : '恢复'}</button>}</td>
        </tr>)}</tbody>
      </table>{!state.campaigns.length && <div className="empty">保存一个计划后，会在这里看到投放状态。</div>}</div>
    </Card>
  </>;
}
