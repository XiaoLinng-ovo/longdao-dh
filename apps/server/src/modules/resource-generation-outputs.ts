import { publicAssetDeliverySql } from './output-delivery-policy.js';

// Aliases are supplied only by server code, never by request parameters.
export function generationVideoSql(asset = 'a') {
  return `${asset}.asset_type='video' AND ${asset}.mime_type LIKE 'video/%'
    AND ${asset}.source_asset_id IS NULL
    AND COALESCE(${asset}.metadata->>'kind','') NOT IN ('ai-original-shot','original-shot','generation-shot','analysis-frame','appeal-private')
    AND COALESCE(${asset}.metadata->>'artifactRole','final') NOT IN ('internal','checkpoint') AND ${publicAssetDeliverySql(asset)}`;
}

export function readyGenerationVideoSql(asset = 'a') {
  return `${generationVideoSql(asset)} AND ${asset}.status='ready' AND ${asset}.byte_size>0
    AND ${asset}.deleted_at IS NULL AND ${asset}.bucket<>'' AND ${asset}.object_key<>''
    AND COALESCE(${asset}.metadata->>'requiresIngest','false')<>'true'
    AND (${asset}.metadata->'mediaValidation' IS NULL OR ${asset}.metadata->'mediaValidation'->>'status'='passed')
    AND NOT EXISTS(SELECT 1 FROM resource_object_checks rc_check
      WHERE rc_check.workspace_id=${asset}.workspace_id AND rc_check.asset_id=${asset}.id
        AND rc_check.bucket=${asset}.bucket AND rc_check.object_key=${asset}.object_key
        AND rc_check.expected_bytes=${asset}.byte_size AND rc_check.status IN ('missing','size-mismatch'))`;
}
