SET search_path TO commerce, public;

ALTER TABLE workspace_settings DROP CONSTRAINT IF EXISTS workspace_settings_section_check;
ALTER TABLE workspace_settings ADD CONSTRAINT workspace_settings_section_check
  CHECK (section IN ('general','data-sources','api-credentials','business-rules','security',
    'product-selection-scores','product-selection-scores:近7天','product-selection-scores:近30天'));
