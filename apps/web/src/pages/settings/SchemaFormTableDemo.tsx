import { createColumnHelper } from '@tanstack/react-table';
import { PageHeader } from '../../components/PageHeader';
import { Card } from '../../components/ui';
import { SchemaForm } from '../../components/forms/SchemaForm';
import { TanStackDataTable, dataTableFeatures } from '../../components/tables/TanStackDataTable';
import { campaignDraftSchema, productSelectionSchema, type CampaignDraftInput, type ProductSelectionInput } from '../../lib/validation';

type DemoCampaignRow = CampaignDraftInput & { id: string };

const productOptions = ['p001', 'p002', 'p003'];

const columnHelper = createColumnHelper<typeof dataTableFeatures, DemoCampaignRow>();

const demoColumns = columnHelper.columns([
  columnHelper.accessor('id', {
    header: 'ID',
    cell: (info) => info.getValue(),
  }),
  columnHelper.accessor('accountId', {
    header: '账户',
    cell: (info) => info.getValue(),
  }),
  columnHelper.accessor('productId', {
    header: '商品',
    cell: (info) => info.getValue(),
  }),
  columnHelper.accessor('videoId', {
    header: '视频',
    cell: (info) => info.getValue(),
  }),
  columnHelper.accessor('dailyBudget', {
    header: '日预算',
    cell: (info) => `¥${Number(info.getValue()).toLocaleString()}`,
  }),
  columnHelper.accessor('start', {
    header: '开始',
    cell: (info) => info.getValue(),
  }),
  columnHelper.accessor('end', {
    header: '结束',
    cell: (info) => info.getValue(),
  }),
  columnHelper.accessor('targetRoi', {
    header: '目标 ROI',
    cell: (info) => Number(info.getValue()).toFixed(2),
  }),
]);

export function SchemaFormTableDemo() {
  const rows: DemoCampaignRow[] = [
    {
      id: 'c002',
      accountId: 'accounts/douyin-main',
      productId: 'p002',
      videoId: 'v027',
      dailyBudget: 4200,
      start: '2026-09-15',
      end: '2026-09-22',
      targetRoi: 2.3,
    },
    {
      id: 'c001',
      accountId: 'accounts/douyin-test',
      productId: 'p001',
      videoId: 'v011',
      dailyBudget: 1800,
      start: '2026-09-14',
      end: '2026-09-21',
      targetRoi: 1.8,
    },
    {
      id: 'c003',
      accountId: 'accounts/douyin-growth',
      productId: 'p003',
      videoId: 'v042',
      dailyBudget: 8600,
      start: '2026-09-16',
      end: '2026-09-30',
      targetRoi: 3.1,
    },
    {
      id: 'c004',
      accountId: 'accounts/douyin-main',
      productId: 'p001',
      videoId: 'v015',
      dailyBudget: 3200,
      start: '2026-09-17',
      end: '2026-09-25',
      targetRoi: 1.6,
    },
    {
      id: 'c005',
      accountId: 'accounts/douyin-test',
      productId: 'p002',
      videoId: 'v031',
      dailyBudget: 950,
      start: '2026-09-18',
      end: '2026-09-24',
      targetRoi: 2.7,
    },
    {
      id: 'c006',
      accountId: 'accounts/douyin-growth',
      productId: 'p003',
      videoId: 'v036',
      dailyBudget: 6700,
      start: '2026-09-19',
      end: '2026-10-03',
      targetRoi: 2.1,
    },
    {
      id: 'c007',
      accountId: 'accounts/douyin-main',
      productId: 'p002',
      videoId: 'v012',
      dailyBudget: 2200,
      start: '2026-09-20',
      end: '2026-09-28',
      targetRoi: 1.9,
    },
  ];

  return (
    <>
      <PageHeader
        eyebrow="基础能力演示"
        title="Schema 表单与 TanStack 表格"
        description="演示 zod + react-hook-form 的手动 resolver，以及 TanStack React Table 排序与客户端分页。"
      />

      <div className="grid two">
        <Card title="投放草稿表单" subtitle="使用 campaignDraftSchema 校验">
          <SchemaForm
            schema={campaignDraftSchema}
            onSubmit={(values) => {
              alert(`表单已提交：\n${JSON.stringify(values, null, 2)}`);
            }}
          >
            {({ register, errors }) => (
              <div className="form-grid">
                <label>
                  账户
                  <input placeholder="accounts/douyin-test" {...register('accountId')} />
                  {errors.accountId && <small className="error">{String(errors.accountId.message)}</small>}
                </label>
                <label>
                  商品
                  <input placeholder="p001" {...register('productId')} />
                  {errors.productId && <small className="error">{String(errors.productId.message)}</small>}
                </label>
                <label>
                  视频
                  <input placeholder="v011" {...register('videoId')} />
                  {errors.videoId && <small className="error">{String(errors.videoId.message)}</small>}
                </label>
                <label>
                  日预算
                  <input type="number" placeholder="2000" {...register('dailyBudget')} />
                  {errors.dailyBudget && <small className="error">{String(errors.dailyBudget.message)}</small>}
                </label>
                <label>
                  开始日期
                  <input type="date" {...register('start')} />
                  {errors.start && <small className="error">{String(errors.start.message)}</small>}
                </label>
                <label>
                  结束日期
                  <input type="date" {...register('end')} />
                  {errors.end && <small className="error">{String(errors.end.message)}</small>}
                </label>
                <label>
                  目标 ROI
                  <input type="number" step="0.1" placeholder="2.0" {...register('targetRoi')} />
                  {errors.targetRoi && <small className="error">{String(errors.targetRoi.message)}</small>}
                </label>
                <div className="form-actions">
                  <button className="btn" type="submit">提交草稿</button>
                </div>
              </div>
            )}
          </SchemaForm>
        </Card>

        <Card title="商品选择校验" subtitle="至少选择一个商品">
          <SchemaForm
            schema={productSelectionSchema}
            onSubmit={(values: ProductSelectionInput) => {
              alert(`商品选择有效：${values.selectedProductIds.join(', ')}`);
            }}
          >
            {({ register, errors }) => (
              <div className="form-grid">
                <fieldset>
                  <legend>选择商品</legend>
                  <div className="checkbox-list">
                    {productOptions.map((id) => (
                      <label key={id}>
                        <input type="checkbox" value={id} {...register('selectedProductIds')} />
                        商品 {id}
                      </label>
                    ))}
                  </div>
                  {errors.selectedProductIds && <small className="error">{String(errors.selectedProductIds.message)}</small>}
                </fieldset>
                <label>
                  当前商品
                  <select className="ui-select" {...register('activeProductId')}>
                    <option value="">请选择当前商品</option>
                    {productOptions.map((id) => <option key={id} value={id}>商品 {id}</option>)}
                  </select>
                  {errors.activeProductId && <small className="error">{String(errors.activeProductId.message)}</small>}
                </label>
                <div className="form-actions">
                  <button className="btn" type="submit">校验选择</button>
                </div>
              </div>
            )}
          </SchemaForm>
        </Card>
      </div>

      <Card title="已提交 / 示例投放数据" subtitle="点击表头排序，底部分页控件为客户端分页">
        <TanStackDataTable columns={demoColumns} data={rows} pageSize={5} />
      </Card>
    </>
  );
}
