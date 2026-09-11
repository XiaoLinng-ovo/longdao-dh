import { query } from '../../infrastructure/postgres.js';

export type ProductRecord = {
  id: string;
  workspaceId: string;
  brandId: string | null;
  title: string;
  categoryPath: string[];
  metadata: Record<string, unknown>;
  status: string;
  createdAt: string;
  updatedAt: string;
};

export async function listProducts(input: { workspaceId?: string; page: number; pageSize: number }) {
  if (!input.workspaceId) return undefined;
  const offset = (input.page - 1) * input.pageSize;
  const rows = await query<ProductRecord>(
    `SELECT id, workspace_id AS "workspaceId", brand_id AS "brandId", title,
            category_path AS "categoryPath", metadata, status,
            created_at AS "createdAt", updated_at AS "updatedAt"
       FROM products
      WHERE workspace_id = $1 AND status = 'active'
      ORDER BY updated_at DESC
      LIMIT $2 OFFSET $3`,
    [input.workspaceId, input.pageSize, offset],
  );
  const total = await query<{ count: string }>(
    `SELECT count(*)::text AS count FROM products WHERE workspace_id = $1 AND status = 'active'`,
    [input.workspaceId],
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
