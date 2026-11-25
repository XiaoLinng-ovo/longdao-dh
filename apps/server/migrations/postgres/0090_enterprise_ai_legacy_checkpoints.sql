SET search_path TO commerce, public;
-- Preserve the original version for existing paid shots; runtime fingerprint checks still reject mismatches.
UPDATE fission_original_shots shot SET enterprise_config_id=c.id,enterprise_config_revision=1
FROM workspaces w JOIN enterprise_ai_settings s ON s.organization_id=w.organization_id
JOIN enterprise_ai_configs c ON c.organization_id=s.organization_id
JOIN enterprise_ai_config_versions v ON v.config_id=c.id AND v.revision=1 AND v.legacy_source_id=s.organization_id
WHERE shot.workspace_id=w.id AND shot.enterprise_config_id IS NULL
AND v.model=s.bindings->>'video_generation' AND shot.created_at<=v.created_at
AND (shot.provider_job_id IS NOT NULL OR shot.asset_id IS NOT NULL);
