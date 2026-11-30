SET search_path TO commerce, public;
ALTER TABLE reference_analysis_runs ADD COLUMN secondary_asr jsonb;
ALTER TABLE reference_analysis_chunks DROP CONSTRAINT reference_analysis_chunks_kind_check;
ALTER TABLE reference_analysis_chunks ADD CONSTRAINT reference_analysis_chunks_kind_check CHECK(kind IN ('audio','visual','repair','fusion','ocr','boundary','primary-repair','secondary-repair'));
