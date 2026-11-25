import type { PoolClient } from 'pg';
import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import type { ProductBrief } from '../infrastructure/original-plan.js';
import { productBriefView } from './fission-product-reference.js';

export type CreationBrief = ProductBrief & { hasMainImage?: boolean; mainImageVersion?: string };

// Older batches may recover only from their own execution evidence, never shared catalog edits.
export const creationItemDraftSql = `CASE WHEN i.draft ? 'productBrief' THEN i.draft ELSE i.draft || COALESCE((
  SELECT jsonb_build_object('productBrief',gv.parameters->'productBrief') FROM fission_batch_tasks history
  JOIN fission_batches owner ON owner.id=history.batch_id AND owner.workspace_id=history.workspace_id
  JOIN generation_tasks g ON g.id=history.task_id AND g.workspace_id=owner.workspace_id AND g.created_by=owner.created_by
  JOIN generation_versions gv ON gv.task_id=g.id AND gv.workspace_id=g.workspace_id
  WHERE history.item_id=i.id AND history.workspace_id=i.workspace_id AND jsonb_typeof(gv.parameters->'productBrief')='object'
  ORDER BY gv.created_at DESC,gv.id DESC LIMIT 1),'{}'::jsonb) END`;

// Catalog metadata is shared; operator-entered creative briefs are not.
export async function creationProductBrief(workspaceId: string, productId: string,
  draft: Record<string, unknown>, fresh = false, client?: PoolClient): Promise<CreationBrief> {
  const sql = "SELECT title,metadata FROM products WHERE id=$1 AND workspace_id=$2 AND status='active'"+(client?" FOR SHARE":"");
  const result = client ? await client.query(sql, [productId, workspaceId]) : await query(sql, [productId, workspaceId]);
  const product = result?.rows[0];
  if (!product) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
  const metadata = { ...product.metadata };
  delete metadata.fissionProductBrief;
  if (!fresh && draft.productBrief) metadata.fissionProductBrief = draft.productBrief;
  return productBriefView(product.title, metadata);
}

export async function taskProductBrief(workspaceId: string, taskId: string, client?: PoolClient): Promise<CreationBrief | undefined> {
  const execute=client?client.query.bind(client):query;
  const result = await execute(`SELECT i.product_id,`+creationItemDraftSql+` AS draft FROM fission_batch_tasks bt
    JOIN fission_batch_items i ON i.id=bt.item_id AND i.workspace_id=bt.workspace_id
    JOIN fission_batches b ON b.id=bt.batch_id AND b.workspace_id=bt.workspace_id
    JOIN generation_tasks g ON g.id=bt.task_id AND g.workspace_id=bt.workspace_id AND g.created_by=b.created_by
    WHERE bt.task_id=$1 AND bt.workspace_id=$2 AND b.recreation_session_id IS NULL`+(client?' FOR SHARE OF i':''), [taskId, workspaceId]);
  const item = result?.rows[0];
  if(item?.product_id)return creationProductBrief(workspaceId, item.product_id, item.draft,false,client);
  const legacy=await execute(`SELECT g.product_id,(SELECT v.parameters->'productBrief' FROM generation_versions v
    WHERE v.task_id=g.id AND v.workspace_id=g.workspace_id AND jsonb_typeof(v.parameters->'productBrief')='object'
    ORDER BY v.created_at DESC,v.id DESC LIMIT 1) AS brief FROM generation_tasks g WHERE g.id=$1 AND g.workspace_id=$2`,[taskId,workspaceId]);
  const task=legacy?.rows[0];
  return task?.product_id ? creationProductBrief(workspaceId,task.product_id,task.brief?{productBrief:task.brief}:{},false,client) : undefined;
}
