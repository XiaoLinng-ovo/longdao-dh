SET search_path TO commerce, public;

-- Older catalogue mirrors could inherit the publisher's private fission brief.
-- Only unlink IDs whose asset belongs to the mirror's recorded publisher.
WITH repaired AS (
  SELECT p.id, p.metadata->'fissionProductBrief' AS old_brief,
         source.metadata->'fissionProductBrief' AS source_brief,
         COALESCE(jsonb_agg(ref.id ORDER BY ref.position) FILTER (WHERE a.id IS NULL), '[]'::jsonb) AS retained
  FROM products p
  LEFT JOIN products source ON source.id::text = p.metadata->>'sharedCatalogueProductId'
    AND source.workspace_id::text = p.metadata->>'sharedCatalogueWorkspaceId'
  CROSS JOIN LATERAL jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(p.metadata->'fissionProductBrief'->'imageAssetIds') = 'array'
      THEN p.metadata->'fissionProductBrief'->'imageAssetIds' ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS ref(id, position)
  LEFT JOIN assets a ON a.id::text = ref.id AND a.workspace_id::text = p.metadata->>'sharedCatalogueWorkspaceId'
    AND a.workspace_id <> p.workspace_id
  WHERE p.metadata ? 'sharedCatalogueWorkspaceId'
  GROUP BY p.id, source.id
  HAVING count(a.id) > 0
)
UPDATE products p
SET metadata = CASE WHEN r.retained = '[]'::jsonb AND r.old_brief = r.source_brief
  THEN p.metadata - 'fissionProductBrief'
  ELSE jsonb_set(p.metadata, '{fissionProductBrief}', (r.old_brief - 'revision') || jsonb_build_object('imageAssetIds', r.retained))
END
FROM repaired r
WHERE p.id = r.id AND p.metadata->'fissionProductBrief' = r.old_brief;
