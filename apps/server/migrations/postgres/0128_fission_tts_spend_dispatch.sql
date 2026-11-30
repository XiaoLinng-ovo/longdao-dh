SET search_path TO commerce, public;

ALTER TABLE fission_speech_spend_authorizations
 DROP CONSTRAINT fission_speech_spend_authorizations_stage_check,
 DROP CONSTRAINT fission_speech_spend_authorizations_max_request_units_check;
ALTER TABLE fission_speech_spend_authorizations
 ADD CONSTRAINT fission_speech_spend_authorizations_stage_check CHECK(stage IN ('reference-asr','reference-ocr','speech')),
 ADD CONSTRAINT fission_speech_spend_authorizations_max_request_units_check
 CHECK(max_request_units BETWEEN 1 AND CASE WHEN stage='speech' THEN 1200 ELSE 600 END),
 ADD CONSTRAINT fission_speech_spend_authorizations_tts_revision_check CHECK(stage<>'speech' OR secondary_revision IS NULL);
