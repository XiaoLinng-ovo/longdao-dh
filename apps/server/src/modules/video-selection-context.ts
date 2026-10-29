import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';

export type SelectionVideoContext = {
  selectedId: string;
  productId: string;
  externalId: string | null;
  title: string;
  categoryPath: string[];
  sourceProductId: string | null;
  productUrl: string | null;
  allowTitleMatch: boolean;
};

/** Resolve source IDs against the current workspace, never against another tenant. */
export async function loadSelectionVideoContext(workspaceId: string, selectedIds: string[], dependencies = { query }): Promise<SelectionVideoContext[]> {
  const ids = [...new Set(selectedIds)];
  if (!ids.length) return [];
  const found = await dependencies.query<{
    id: string; externalId: string | null; title: string; categoryPath: string[];
    sourceProductId: string | null; productUrl: string | null; titleCount: string;
  }>(
    `SELECT p.id, p.external_id AS "externalId", p.title, p.category_path AS "categoryPath",
       COALESCE(NULLIF(p.metadata->'rawCollection'->>'productId', ''), NULLIF(p.metadata->>'productId', '')) AS "sourceProductId",
       COALESCE(NULLIF(p.metadata->'rawCollection'->>'productUrl', ''), NULLIF(p.metadata->>'productUrl', '')) AS "productUrl",
       (SELECT count(*) FROM commerce.products other WHERE other.workspace_id = p.workspace_id AND other.status = 'active' AND other.title = p.title) AS "titleCount"
     FROM commerce.products p WHERE p.workspace_id = $1 AND p.status = 'active'
       AND (p.id::text = ANY($2::text[]) OR p.external_id = ANY($2::text[]))`,
    [workspaceId, ids],
  );
  const rows = found?.rows ?? [];
  return ids.map((selectedId) => {
    const matches = rows.filter((row) => row.id === selectedId || row.externalId === selectedId);
    if (matches.length !== 1) throw new HttpError(404, 'PRODUCT_SELECTION_PRODUCT_NOT_FOUND', '选中商品在当前工作空间不存在、已停用或标识不唯一，请返回选品页重新选择。');
    const row = matches[0];
    return {
      selectedId, productId: row.id, externalId: row.externalId, title: row.title,
      categoryPath: row.categoryPath ?? [], sourceProductId: row.sourceProductId, productUrl: row.productUrl,
      allowTitleMatch: Number(row.titleCount) === 1,
    };
  });
}
