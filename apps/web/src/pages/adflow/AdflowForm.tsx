import { Card } from '../../components/ui';
import type { CampaignProduct, CampaignVideo } from '../../features/campaigns/campaign-context';
import type { AdAccount } from '../../features/workspace/types';

type SelectionItem = { id: string; title: string };

type SelectionCardGroupProps = {
  label: string;
  items: readonly SelectionItem[];
  value: string;
  emptyText: string;
  testIdPrefix: string;
  onChange: (value: string) => void;
};

function SelectionCardGroup({ label, items, value, emptyText, testIdPrefix, onChange }: SelectionCardGroupProps) {
  return (
    <label className="selection-module" data-testid={`${testIdPrefix}.group`}>
      <span className="selection-module-heading"><span>{label}</span></span>
      <select className="ui-select selection-module-select" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} data-testid={testIdPrefix} disabled={!items.length}>
        {items.length ? items.map((item) => <option key={item.id} value={item.id}>{item.title}</option>) : <option value="">{emptyText}</option>}
      </select>

    </label>
  );
}

type Props = {
  budget: number;
  target: number;
  startDate: string;
  endDate: string;
  products: readonly CampaignProduct[];
  videos: readonly CampaignVideo[];
  accounts: readonly AdAccount[];
  accountId: string;
  product: string;
  video: string;
  editing?: boolean;
  setAccountId: (v: string) => void;
  setBudget: (v: number) => void;
  setTarget: (v: number) => void;
  setStartDate: (v: string) => void;
  setEndDate: (v: string) => void;
  setProduct: (v: string) => void;
  setVideo: (v: string) => void;
  onCancel: () => void;
  onSave: () => void;
};

export function AdflowForm({
  budget,
  target,
  startDate,
  endDate,
  products,
  videos,
  accounts,
  accountId,
  product,
  video,
  editing = false,
  setAccountId,
  setBudget,
  setTarget,
  setStartDate,
  setEndDate,
  setProduct,
  setVideo,
  onCancel,
  onSave,
}: Props) {


  return (
    <Card title="投流计划配置">
      <div className="form-grid">
        <div className="adflow-selection-strip" data-testid="campaign.selection-strip">
          <div className="adflow-selection-track">
            <SelectionCardGroup
              label="广告账户"

              items={accounts.map((account) => ({
                id: account.id,
                title: account.displayName,


              }))}
              value={accountId}
              emptyText="暂无可用广告账户"
              testIdPrefix="campaign.account"
              onChange={setAccountId}
            />
            <SelectionCardGroup
              label="投放商品"

              items={products.map((item) => ({ id: item.id, title: item.name }))}
              value={product}
              emptyText="暂无可投商品"
              testIdPrefix="campaign.product"
              onChange={setProduct}
            />
            <SelectionCardGroup
              label="视频素材"

              items={videos.map((item) => ({ id: item.id, title: item.title }))}
              value={video}
              emptyText="暂无可投视频素材"
              testIdPrefix="campaign.video"
              onChange={setVideo}
            />
          </div>
        </div>
        <label>日预算（元）<input type="number" min="100" value={budget} onChange={(e) => setBudget(Number(e.target.value))} data-testid="campaign.budget" /></label>
        <label>目标 ROI<input type="number" min="0.1" step="0.1" value={target} onChange={(e) => setTarget(Number(e.target.value))} data-testid="campaign.roi" /></label>
        <label>投放开始日期<input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} data-testid="campaign.start" /></label>
        <label>投放结束日期<input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} data-testid="campaign.end" /></label>
      </div>
      <div className="form-actions">
        <button className="btn outline" onClick={onCancel}>{editing ? '取消编辑' : '取消'}</button>
        <button className="btn primary" onClick={onSave}>{editing ? '更新草稿' : '保存草稿'}</button>
      </div>
    </Card>
  );
}
