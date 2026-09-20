import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '../../components/PageHeader';
import {
  dataQueryKeys,
  useAssetsQuery,
  useBudgetsQuery,
  useCategoriesQuery,
  useChannelsQuery,
  useCreatorsQuery,
  useOrdersQuery,
} from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';

const tabLabels = {
  assets: '素材资产',
  categories: '类目',
  channels: '渠道',
  creators: '达人',
  orders: '订单',
  budgets: '预算',
} as const;

type ResourceTab = keyof typeof tabLabels;

function formatDate(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function money(value: number): string {
  return `¥${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function Empty({ label }: { label: string }) {
  return <div className="empty" role="status">暂无{label}数据</div>;
}

export function ResourceCenterPage() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<ResourceTab>('categories');
  const [refundingId, setRefundingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [objectKey, setObjectKey] = useState('');
  const [uploadUrl, setUploadUrl] = useState('');
  const assetsQuery = useAssetsQuery();
  const categoriesQuery = useCategoriesQuery();
  const channelsQuery = useChannelsQuery();
  const creatorsQuery = useCreatorsQuery();
  const ordersQuery = useOrdersQuery();
  const budgetsQuery = useBudgetsQuery();

  const refundOrder = async (id: string) => {
    setActionError('');
    setRefundingId(id);
    try {
      await client.orders.refund(id, { status: 'refunded' });
      await queryClient.invalidateQueries({ queryKey: dataQueryKeys.orders('all') });
    } catch {
      setActionError('订单退款失败，请稍后重试。');
    } finally {
      setRefundingId(null);
    }
  };

  const requestUploadUrl = async () => {
    setActionError('');
    const key = objectKey.trim();
    if (!key) return;
    try {
      const result = await client.assets.uploadUrl({
        assetType: 'video',
        mimeType: 'video/mp4',
        objectKey: key,
      });
      setUploadUrl(result.uploadUrl);
    } catch {
      setActionError('上传授权申请失败，请稍后重试。');
    }
  };

  const updateAssetStatus = async (id: string, status: 'ready' | 'failed') => {
    setActionError('');
    try {
      await client.assets.updateStatus(id, { status });
      await queryClient.invalidateQueries({ queryKey: dataQueryKeys.assets('all') });
    } catch {
      setActionError('素材状态更新失败，请稍后重试。');
    }
  };

  return (
    <div className="page-card">
      <PageHeader
        eyebrow="11 · 资源中心"
        title="运营资源统一查看"
        description="集中查看类目、渠道、达人、订单和预算资源，保持业务数据口径一致。"
      />

      <div className="tab-bar">
        {(Object.keys(tabLabels) as ResourceTab[]).map((key) => (
          <button key={key} className={'tab ' + (tab === key ? 'on' : '')} onClick={() => setTab(key)}>{tabLabels[key]}</button>
        ))}
      </div>
      {actionError && <div className="state-page error" role="alert">{actionError}</div>}

      {tab === 'assets' && (
        <section className="table-panel">
          <div className="card-header"><div><h3>素材资产</h3><span>视频、图片、文档等对象的处理与可用状态</span></div></div>
          <div className="form-inline">
            <input
              aria-label="素材对象键"
              placeholder="objectKey，如 assets/input/chunk-1.mp4"
              value={objectKey}
              onChange={(event) => setObjectKey(event.target.value)}
            />
            <button className="btn outline" onClick={() => void requestUploadUrl()} disabled={!objectKey.trim()}>申请上传授权</button>
            {uploadUrl && <span className="muted" role="status">上传地址已生成</span>}
          </div>
          {assetsQuery.isLoading && <div className="empty" role="status">正在加载素材资产...</div>}
          {assetsQuery.isError && !assetsQuery.isLoading && <div className="empty" role="alert">素材资产暂时无法加载，请稍后重试。</div>}
          {!assetsQuery.isLoading && !assetsQuery.isError && assetsQuery.data?.length === 0 && <Empty label="素材资产" />}
          {!assetsQuery.isLoading && !assetsQuery.isError && assetsQuery.data && assetsQuery.data.length > 0 && (
            <table>
              <thead><tr><th>ID</th><th>类型</th><th>MIME</th><th>大小</th><th>时长(秒)</th><th>状态</th><th>来源</th><th>操作</th></tr></thead>
              <tbody>{assetsQuery.data.map((asset) => (
                <tr key={asset.id}>
                  <td>{asset.id}</td><td>{asset.assetType}</td><td>{asset.mimeType}</td><td>{asset.byteSize.toLocaleString('zh-CN')}</td><td>{asset.durationSeconds}</td><td>{asset.status}</td><td>{asset.sourceAssetId}</td>
                  <td>
                    {asset.status !== 'ready' && <button className="btn outline" onClick={() => void updateAssetStatus(asset.id, 'ready')}>标记可用</button>}
                    {asset.status !== 'failed' && asset.status !== 'invalid' && <button className="btn outline" onClick={() => void updateAssetStatus(asset.id, 'failed')}>标记失败</button>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </section>
      )}
      {tab === 'categories' && (
        <section className="table-panel">
          <div className="card-header"><div><h3>类目资源</h3><span>选品与商品目录的基础结构</span></div></div>
          {categoriesQuery.isLoading && <div className="empty" role="status">正在加载类目...</div>}
          {categoriesQuery.isError && !categoriesQuery.isLoading && <div className="empty" role="alert">类目暂时无法加载，请稍后重试。</div>}
          {!categoriesQuery.isLoading && !categoriesQuery.isError && categoriesQuery.data?.length === 0 && <Empty label="类目" />}
          {!categoriesQuery.isLoading && !categoriesQuery.isError && categoriesQuery.data && categoriesQuery.data.length > 0 && (
            <table>
              <thead><tr><th>ID</th><th>名称</th><th>父级</th><th>层级</th><th>状态</th></tr></thead>
              <tbody>{categoriesQuery.data.map((category) => (
                <tr key={category.id}>
                  <td>{category.id}</td><td>{category.name}</td><td>{category.parentId ?? '—'}</td><td>{category.level}</td><td>{category.status}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </section>
      )}

      {tab === 'channels' && (
        <section className="table-panel">
          <div className="card-header"><div><h3>渠道资源</h3><span>用于广告与素材的渠道口径</span></div></div>
          {channelsQuery.isLoading && <div className="empty" role="status">正在加载渠道...</div>}
          {channelsQuery.isError && !channelsQuery.isLoading && <div className="empty" role="alert">渠道暂时无法加载，请稍后重试。</div>}
          {!channelsQuery.isLoading && !channelsQuery.isError && channelsQuery.data?.length === 0 && <Empty label="渠道" />}
          {!channelsQuery.isLoading && !channelsQuery.isError && channelsQuery.data && channelsQuery.data.length > 0 && (
            <table>
              <thead><tr><th>ID</th><th>编码</th><th>名称</th><th>状态</th><th>更新时间</th></tr></thead>
              <tbody>{channelsQuery.data.map((channel) => (
                <tr key={channel.id}>
                  <td>{channel.id}</td><td>{channel.code}</td><td>{channel.name}</td><td>{channel.status}</td><td>{formatDate(channel.updatedAt)}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </section>
      )}

      {tab === 'creators' && (
        <section className="table-panel">
          <div className="card-header"><div><h3>达人资源</h3><span>用于素材筛选和投放合作</span></div></div>
          {creatorsQuery.isLoading && <div className="empty" role="status">正在加载达人...</div>}
          {creatorsQuery.isError && !creatorsQuery.isLoading && <div className="empty" role="alert">达人暂时无法加载，请稍后重试。</div>}
          {!creatorsQuery.isLoading && !creatorsQuery.isError && creatorsQuery.data?.length === 0 && <Empty label="达人" />}
          {!creatorsQuery.isLoading && !creatorsQuery.isError && creatorsQuery.data && creatorsQuery.data.length > 0 && (
            <table>
              <thead><tr><th>ID</th><th>达人</th><th>平台</th><th>等级</th><th>粉丝数</th></tr></thead>
              <tbody>{creatorsQuery.data.map((creator) => (
                <tr key={creator.id}>
                  <td>{creator.id}</td><td>{creator.displayName}</td><td>{creator.platform}</td><td>{creator.tier ?? '—'}</td><td>{creator.followerCount.toLocaleString('zh-CN')}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </section>
      )}

      {tab === 'orders' && (
        <section className="table-panel">
          <div className="card-header"><div><h3>订单资源</h3><span>用于归因、退款和财务复盘</span></div></div>
          {ordersQuery.isLoading && <div className="empty" role="status">正在加载订单...</div>}
          {ordersQuery.isError && !ordersQuery.isLoading && <div className="empty" role="alert">订单暂时无法加载，请稍后重试。</div>}
          {!ordersQuery.isLoading && !ordersQuery.isError && ordersQuery.data?.length === 0 && <Empty label="订单" />}
          {!ordersQuery.isLoading && !ordersQuery.isError && ordersQuery.data && ordersQuery.data.length > 0 && (
            <table>
              <thead><tr><th>ID</th><th>平台订单号</th><th>状态</th><th>金额</th><th>退款</th><th>下单时间</th><th>操作</th></tr></thead>
              <tbody>{ordersQuery.data.map((order) => (
                <tr key={order.id}>
                  <td>{order.id}</td><td>{order.externalOrderId}</td><td>{order.status}</td><td>{money(order.amount)}</td><td>{money(order.refundAmount)}</td><td>{order.orderedAt ? formatDate(order.orderedAt) : '—'}</td>
                  <td>{order.status === 'paid' || order.status === 'partial_refund'
                    ? <button className="btn outline" onClick={() => void refundOrder(order.id)} disabled={refundingId === order.id}>全额退款</button>
                    : <span>—</span>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </section>
      )}

      {tab === 'budgets' && (
        <section className="table-panel">
          <div className="card-header"><div><h3>预算资源</h3><span>用于投流计划预算和消耗跟踪</span></div></div>
          {budgetsQuery.isLoading && <div className="empty" role="status">正在加载预算...</div>}
          {budgetsQuery.isError && !budgetsQuery.isLoading && <div className="empty" role="alert">预算暂时无法加载，请稍后重试。</div>}
          {!budgetsQuery.isLoading && !budgetsQuery.isError && budgetsQuery.data?.length === 0 && <Empty label="预算" />}
          {!budgetsQuery.isLoading && !budgetsQuery.isError && budgetsQuery.data && budgetsQuery.data.length > 0 && (
            <table>
              <thead><tr><th>ID</th><th>渠道</th><th>金额</th><th>已消耗</th><th>状态</th></tr></thead>
              <tbody>{budgetsQuery.data.map((budget) => (
                <tr key={budget.id}>
                  <td>{budget.id}</td><td>{budget.channel}</td><td>{money(budget.amount)}</td><td>{money(budget.spent)}</td><td>{budget.status}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
