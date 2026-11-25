import { useFailureState } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '../../components/PageHeader';
import { dataQueryKeys, useBrandsQuery } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';

function formatDate(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function jsonString(value: Record<string, unknown> | undefined): string {
  if (!value || Object.keys(value).length === 0) return '';
  return JSON.stringify(value, null, 2);
}

export function BrandsPage() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const brandsQuery = useBrandsQuery();
  const [name, setName] = useState('');
  const [metadataText, setMetadataText] = useState('');
  const [actionError, setActionError] = useFailureState('品牌操作', true);
  const [success, setSuccess] = useState('');

  const createMutation = useMutation({
    mutationFn: (input: { name: string; metadata?: Record<string, unknown> }) => client.brands.create(input),
    onSuccess: async () => {
      setName('');
      setMetadataText('');
      setActionError('');
      setSuccess('品牌已创建，并关联到当前工作空间。');
      await queryClient.invalidateQueries({ queryKey: dataQueryKeys.brands('all') });
    },
    onError: () => {
      setSuccess('');
      setActionError('品牌创建失败，请检查名称是否已被使用。');
    },
  });

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setActionError('');
    setSuccess('');

    let metadata: Record<string, unknown> | undefined;
    if (metadataText.trim()) {
      try {
        const parsed = JSON.parse(metadataText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('must be object');
        metadata = parsed as Record<string, unknown>;
      } catch {
        setActionError('元数据必须是合法的 JSON 对象。');
        return;
      }
    }
    createMutation.mutate({ name: trimmed, metadata });
  };

  const brands = brandsQuery.data ?? [];

  return (
    <div className="page-card">
      <OperationProgress active={createMutation.isPending} title="正在创建品牌" />
      <PageHeader
        eyebrow="品牌目录"
        title="品牌资产"
        
      />

      <section className="card">
        <div className="card-header"><div><h3>新增品牌</h3></div></div>
        <div className="card-body">
          <form className="toolbar" onSubmit={handleSubmit}>
            <label>
              品牌名称
              <input aria-label="品牌名称" required value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            <label>
              元数据(JSON, 可选)
              <textarea aria-label="元数据JSON" rows={3} value={metadataText} onChange={(event) => setMetadataText(event.target.value)} placeholder={'{"industry":"美妆"}'} />
            </label>
            <button className="btn primary" type="submit" disabled={createMutation.isPending}>
              {createMutation.isPending ? '创建中...' : '创建品牌'}
            </button>
          </form>
        </div>
      </section>

      {actionError && <div className="state-page error" role="alert">{actionError}</div>}
      {success && <div className="state-page" role="status">{success}</div>}

      {brandsQuery.isLoading && <OperationProgress title="正在加载品牌..." />}
      {brandsQuery.isError && !brandsQuery.isLoading && <div className="empty" role="alert">品牌数据暂时无法加载，请稍后重试。</div>}
      {!brandsQuery.isLoading && !brandsQuery.isError && brands.length === 0 && <div className="empty">当前工作空间暂无品牌。</div>}
      {!brandsQuery.isLoading && !brandsQuery.isError && brands.length > 0 && (
        <div className="table-panel">
          <table>
            <thead><tr><th>名称</th><th>ID</th><th>元数据</th><th>创建时间</th></tr></thead>
            <tbody>
              {brands.map((brand) => (
                <tr key={brand.id}>
                  <td>{brand.name}</td>
                  <td>{brand.id}</td>
                  <td><pre>{jsonString(brand.metadata) || '—'}</pre></td>
                  <td>{formatDate(brand.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
