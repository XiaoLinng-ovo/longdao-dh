import { useFailureState } from '../../app/useFailureFeedback';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { OperationProgress } from '../../components/OperationProgress';
import { advertisingEnabled } from '../../app/module-visibility';
import { dataQueryKeys, useBudgetsQuery, useCategoriesQuery, useChannelsQuery, useCreatorsQuery, useOrdersQuery } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
const tabLabels = { categories: '类目', channels: '渠道', creators: '达人', orders: '订单', budgets: '预算' } as const;
type ResourceTab = keyof typeof tabLabels;
const visibleTabs = (Object.keys(tabLabels) as ResourceTab[]).filter(tab => advertisingEnabled || !['channels', 'orders', 'budgets'].includes(tab));
function formatDate(value: string) { return new Date(value).toLocaleString('zh-CN', { hour12: false }); }
function money(value: number) { return '¥' + value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function Empty({ label }: { label: string }) { return <div className="empty" role="status">当前工作空间暂无{label}数据。</div>; }
export function ResourceBasicData() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<ResourceTab>('categories');
  const [refundingId, setRefundingId] = useState<string | null>(null);
  const [actionError, setActionError] = useFailureState('退款');
  const categoriesQuery = useCategoriesQuery();
  const channelsQuery = useChannelsQuery({ enabled: advertisingEnabled });
  const creatorsQuery = useCreatorsQuery();
  const ordersQuery = useOrdersQuery({ enabled: advertisingEnabled });
  const budgetsQuery = useBudgetsQuery({ enabled: advertisingEnabled });
  const refundOrder = async (id: string) => {
    if (refundingId) return;
    setActionError(''); setRefundingId(id);
    try { await client.orders.refund(id, { status: 'refunded' }); await queryClient.invalidateQueries({ queryKey: dataQueryKeys.orders('all') }); }
    catch (cause) { setActionError(cause); }
    finally { setRefundingId(null); }
  };
  return <div className="rc-basic">
    <div className="tab-bar">{visibleTabs.map(key => <button key={key} className={'tab ' + (tab === key ? 'on' : '')} onClick={() => setTab(key)}>{tabLabels[key]}</button>)}</div>
    {actionError && <p role="alert">{actionError}</p>}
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
  </div>;
}

