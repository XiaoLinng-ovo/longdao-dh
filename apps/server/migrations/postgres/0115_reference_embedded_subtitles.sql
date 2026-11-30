SET search_path TO commerce, public;

ALTER TABLE reference_analysis_runs ADD COLUMN embedded_subtitle_evidence jsonb;
