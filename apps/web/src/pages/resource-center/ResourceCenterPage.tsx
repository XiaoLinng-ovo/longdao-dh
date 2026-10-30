import { useOperationFeedback } from '../../components/useOperationFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useState } from 'react';
import { advertisingEnabled } from '../../app/module-visibility';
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
import type { Product } from '../../features/workspace/types';

const tabLabels = {
  assets: '素材资产',
  categories: '类目',
  channels: '渠道',
  creators: '达人',
  orders: '订单',
  budgets: '预算',
} as const;

type ResourceTab = keyof typeof tabLabels;
const visibleTabs = (Object.keys(tabLabels) as ResourceTab[]).filter(
  (tab) => advertisingEnabled || !['channels', 'orders', 'budgets'].includes(tab),
);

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
  const { operation, run } = useOperationFeedback();
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<ResourceTab>('categories');
  const [refundingId, setRefundingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [objectKey, setObjectKey] = useState('');
  const [uploadUrl, setUploadUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [productId, setProductId] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');
  const assetsQuery = useAssetsQuery();
  const categoriesQuery = useCategoriesQuery();
  const channelsQuery = useChannelsQuery({ enabled: advertisingEnabled });
  const creatorsQuery = useCreatorsQuery();
  const ordersQuery = useOrdersQuery({ enabled: advertisingEnabled });
  const budgetsQuery = useBudgetsQuery({ enabled: advertisingEnabled });

  useEffect(() => {
    if (tab !== 'assets') return;
    let active = true;
    void client.products.list().then((items) => { if (active) setProducts(items); }).catch(() => { if (active) setActionError('关联商品加载失败，请刷新重试'); });
    return () => { active = false; };
  }, [client, tab]);

  const uploadVideo = async () => {
    if (!file || !productId || !title.trim() || uploading) return;
    setUploading(true);
    setActionError('');
    setUploadStatus('');
    try {
      await client.assets.uploadVideo(file, productId, title);
      await queryClient.invalidateQueries({ queryKey: dataQueryKeys.assets('all') });
      await queryClient.invalidateQueries({ queryKey: dataQueryKeys.videoMaterials() });
      setUploadStatus('视频已上传并完成入库，可直接使用');
    } catch (error) { setActionError(error instanceof Error ? error.message : '视频上传失败'); }
    finally { setUploading(false); }
  };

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
    <div className="page-card resource-center-page">
      <PageHeader
        eyebrow="资源中心"
        title="素材与选品资源"
      />

      <OperationProgress active={uploading || Boolean(refundingId) || Boolean(operation)} title={uploading ? '正在上传视频并入库' : refundingId ? '正在处理退款' : operation} />
      <div className="tab-bar">
        {visibleTabs.map((key) => (
          <button key={key} className={'tab ' + (tab === key ? 'on' : '')} onClick={() => setTab(key)}>{tabLabels[key]}</button>
        ))}
      </div>
      {actionError && <div className="state-page error" role="alert">{actionError}</div>}

      {tab === 'assets' && (
        <section className="table-panel">
          <div className="card-header"><div><h3>素材资产</h3></div></div>
          <div className="form-inline">
            <input type="file" accept="video/mp4" aria-label="上传视频文件" disabled={uploading} onChange={(event) => { const next = event.target.files?.[0] ?? null; setFile(next); setTitle(next?.name.replace(/\.mp4$/i, '') ?? ''); setUploadStatus(''); }} />
            <input aria-label="上传素材标题" value={title} disabled={uploading} onChange={(event) => setTitle(event.target.value)} />
            <select aria-label="上传素材关联商品" value={productId} disabled={uploading} onChange={(event) => setProductId(event.target.value)}><option value="">选择关联商品</option>{products.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
            <button className="btn primary" disabled={uploading || !file || !productId || !title.trim()} onClick={() => void uploadVideo()}>{uploading ? '上传中...' : '上传视频'}</button>
            {uploadStatus ? <span role="status">{uploadStatus}</span> : null}
          </div>
          <div className="form-inline">
            <input
              aria-label="素材对象键"
              value={objectKey}
              onChange={(event) => setObjectKey(event.target.value)}
            />
            <button className="btn outline" onClick={() => void run('正在申请上传授权', requestUploadUrl)} disabled={!objectKey.trim()}>申请上传授权</button>
            {uploadUrl && <span className="muted" role="status">上传地址已生成</span>}
          </div>
          {assetsQuery.isLoading && <OperationProgress title="正在加载素材资产..." />}
          {assetsQuery.isError && !assetsQuery.isLoading && <div className="empty" role="alert">素材资产暂时无法加载，请稍后重试。</div>}
          {!assetsQuery.isLoading && !assetsQuery.isError && assetsQuery.data?.length === 0 && <Empty label="素材资产" />}
          {!assetsQuery.isLoading && !assetsQuery.isError && assetsQuery.data && assetsQuery.data.length > 0 && (
            <table>
              <thead><tr><th>ID</th><th>类型</th><th>MIME</th><th>大小</th><th>时长(秒)</th><th>状态</th><th>资源中心</th><th>来源</th><th>操作</th></tr></thead>
              <tbody>{assetsQuery.data.map((asset) => (
                <tr key={asset.id}>
                  <td>{asset.id}</td><td>{asset.assetType}</td><td>{asset.mimeType}</td><td>{asset.byteSize.toLocaleString('zh-CN')}</td><td>{asset.durationSeconds}</td><td>{asset.status}</td><td>{asset.resourceCenterSaved ? '已保存' : '未保存'}</td><td>{asset.sourceAssetId}</td>
                  <td>
                    {asset.status !== 'ready' && <button className="btn outline" onClick={() => void run('正在更新素材状态', () => updateAssetStatus(asset.id, 'ready'))}>标记可用</button>}
                    {asset.status !== 'failed' && asset.status !== 'invalid' && <button className="btn outline" onClick={() => void run('正在更新素材状态', () => updateAssetStatus(asset.id, 'failed'))}>标记失败</button>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </section>
      )}
      {tab === 'categories' && (
        <section className="table-panel">
          <div className="card-header"><div><h3>类目资源</h3></div></div>
          {categoriesQuery.isLoading && <OperationProgress title="正在加载类目..." />}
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
          <div className="card-header"><div><h3>渠道资源</h3></div></div>
          {channelsQuery.isLoading && <OperationProgress title="正在加载渠道..." />}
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
          <div className="card-header"><div><h3>达人资源</h3></div></div>
          {creatorsQuery.isLoading && <OperationProgress title="正在加载达人..." />}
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
          <div className="card-header"><div><h3>订单资源</h3></div></div>
          {ordersQuery.isLoading && <OperationProgress title="正在加载订单..." />}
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
          <div className="card-header"><div><h3>预算资源</h3></div></div>
          {budgetsQuery.isLoading && <OperationProgress title="正在加载预算..." />}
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
