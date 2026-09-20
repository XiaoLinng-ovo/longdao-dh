import { query } from '../../infrastructure/postgres.js';

export type ProductRecord = {
  id: string;
  workspaceId: string;
  brandId: string | null;
  title: string;
  categoryPath: string[];
  metadata: Record<string, unknown>;
  metrics?: Record<string, unknown> | null;
  status: string;
  createdAt: string;
  updatedAt: string;
};

export type ProductListInput = {
  workspaceId?: string;
  page: number;
  pageSize: number;
  keyword?: string;
  categoryPath?: string[];
  leaderboard?: string;
  period?: string;
  priceRange?: string;
};

export type ProductListResult = {
  items: (ProductRecord & { metrics?: Record<string, unknown> | null })[];
  total: number;
};

const metricField = (field: string, fallback = '0') =>
  `COALESCE(
    NULLIF(pm.metrics->>'${field}', ''),
    NULLIF(p.metadata->>'${field}', ''),
    '${fallback}'
  )::numeric`;

const sortBy = (leaderboard?: string) => {
  switch (leaderboard) {
    case 'settlement':
      return `${metricField('settlement')} DESC`;
    case 'gmv':
      return `${metricField('gmv')} DESC`;
    case 'sales':
      return `${metricField('sales')} DESC`;
    case 'growth':
      return `${metricField('growth')} DESC`;
    default:
      return `COALESCE(${metricField('score', '0')}, (${metricField('conversionRate', '0')} * ${metricField('gmv', '0')} / 100)) DESC`;
  }
};

export async function listProducts(input: ProductListInput): Promise<ProductListResult | undefined> {
  if (!input.workspaceId) return undefined;
  const offset = (input.page - 1) * input.pageSize;
  const categoryPath = (input.categoryPath ?? []).map((item) => item.trim()).filter(Boolean);
  const values: unknown[] = [input.workspaceId];
  const conditions: string[] = ["p.workspace_id = $1", "p.status = 'active'"];
  if (input.keyword?.trim()) {
    values.push(input.keyword.trim());
    conditions.push(`(p.title ILIKE '%'||$${values.length}||'%' OR array_to_string(p.category_path, ' ') ILIKE '%'||$${values.length}||'%')`);
  }
  if (categoryPath.length) {
    values.push(categoryPath);
    conditions.push(`p.category_path @> $${values.length}::text[]`);
  }

  const range = input.priceRange;
  if (range && range !== '全部GMV') {
    const gmv = metricField('gmv');
    if (range === '0-50K') conditions.push(`${gmv} < 50000`);
    if (range === '50-200K') conditions.push(`${gmv} >= 50000 AND ${gmv} < 200000`);
    if (range === '200-500K') conditions.push(`${gmv} >= 200000 AND ${gmv} <= 500000`);
    if (range === '500K以上') conditions.push(`${gmv} > 500000`);
  }

  const where = conditions.join(' AND ');
  const baseFrom = `FROM products p
    LEFT JOIN LATERAL (
      SELECT metrics
        FROM product_metrics pm
       WHERE pm.product_id = p.id
         AND pm.workspace_id = p.workspace_id
       ORDER BY pm.period_end DESC
       LIMIT 1
    ) pm ON true`;
  const rows = await query<ProductRecord & { metrics?: Record<string, unknown> | null }>(
    `SELECT p.id, p.workspace_id AS "workspaceId", p.brand_id AS "brandId", p.title,
            p.category_path AS "categoryPath", p.metadata, p.status,
            p.created_at AS "createdAt", p.updated_at AS "updatedAt",
            pm.metrics
     ${baseFrom}
      WHERE ${where}
      ORDER BY ${sortBy(input.leaderboard)}, p.updated_at DESC, p.id DESC
      LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, input.pageSize, offset],
  );
  const total = await query<{ count: string }>(
    `SELECT count(*)::text AS count ${baseFrom} WHERE ${where}`,
    values,
  );
  if (!rows || !total) return undefined;
  return { items: rows.rows, total: Number(total.rows[0]?.count ?? 0) };
}

export async function createProduct(input: {
  workspaceId: string;
  brandId?: string;
  title: string;
  categoryPath?: string[];
  metadata?: Record<string, unknown>;
}) {
  const result = await query<ProductRecord>(
    `INSERT INTO products (workspace_id, brand_id, title, category_path, metadata)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING id, workspace_id AS "workspaceId", brand_id AS "brandId", title,
               category_path AS "categoryPath", metadata, status,
               created_at AS "createdAt", updated_at AS "updatedAt"`,
    [input.workspaceId, input.brandId ?? null, input.title, input.categoryPath ?? [], JSON.stringify(input.metadata ?? {})],
  );
  return result?.rows[0];
}
