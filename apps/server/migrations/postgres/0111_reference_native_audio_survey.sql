SET search_path TO commerce, public;
ALTER TABLE reference_analysis_runs ADD COLUMN native_audio_survey jsonb;
