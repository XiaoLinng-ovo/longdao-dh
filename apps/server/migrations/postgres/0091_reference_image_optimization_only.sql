-- Retire assignment only; keep model configs, credentials, assets and historical requests.
DELETE FROM enterprise_ai_bindings WHERE capability='reference_image_chat';
UPDATE enterprise_ai_settings SET bindings=bindings-'reference_image_chat',revision=revision+1,updated_at=now()
WHERE bindings ? 'reference_image_chat';
DELETE FROM platform_ai_capabilities WHERE capability='reference_image_chat';
UPDATE enterprise_model_catalog SET capabilities=array_remove(capabilities,'reference_image_chat')
WHERE 'reference_image_chat'=ANY(capabilities);

ALTER TABLE enterprise_ai_bindings DROP CONSTRAINT enterprise_ai_bindings_capability_check;
ALTER TABLE enterprise_ai_bindings ADD CONSTRAINT enterprise_ai_bindings_capability_check
CHECK(capability IN ('storyboard','video_analysis','video_generation','transcript_proofread','reference_image_edit'));
ALTER TABLE platform_ai_capabilities DROP CONSTRAINT platform_ai_capabilities_capability_check;
ALTER TABLE platform_ai_capabilities ADD CONSTRAINT platform_ai_capabilities_capability_check
CHECK(capability IN ('storyboard','video_analysis','video_generation','transcription','speech','transcript_proofread','reference_image_edit'));
ALTER TABLE enterprise_model_catalog DROP CONSTRAINT enterprise_model_catalog_capabilities_check;
ALTER TABLE enterprise_model_catalog ADD CONSTRAINT enterprise_model_catalog_capabilities_check
CHECK(capabilities <@ ARRAY['storyboard','video_analysis','video_generation','transcript_proofread','reference_image_edit']::text[]);
