SET search_path TO commerce, public;

ALTER TABLE original_shot_attempts ADD COLUMN spend_origin_attempt_id uuid;
CREATE FUNCTION validate_shot_spend_origin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF OLD.spend_origin_attempt_id IS DISTINCT FROM NEW.spend_origin_attempt_id THEN
   RAISE EXCEPTION 'VIDEO_SPEND_ORIGIN_IMMUTABLE';
  END IF;
 ELSIF NEW.spend_origin_attempt_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM original_shot_attempts a JOIN fission_original_shots s ON s.id=a.shot_id
  JOIN fission_original_shots target ON target.id=NEW.shot_id AND target.workspace_id=s.workspace_id
  WHERE (a.id=NEW.spend_origin_attempt_id AND a.spend_origin_attempt_id IS NULL)
    OR a.spend_origin_attempt_id=NEW.spend_origin_attempt_id) THEN
  RAISE EXCEPTION 'VIDEO_SPEND_ORIGIN_SCOPE_INVALID' USING ERRCODE='23503';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER shot_spend_origin BEFORE INSERT OR UPDATE ON original_shot_attempts
 FOR EACH ROW EXECUTE FUNCTION validate_shot_spend_origin();

ALTER TABLE fission_chat_spend_authorizations ADD COLUMN video_max_clip_seconds integer,
 ADD COLUMN video_quote_no_charge_sha256 text;
ALTER TABLE fission_chat_spend_authorizations DROP CONSTRAINT fission_chat_spend_authorizations_stage_check,
 DROP CONSTRAINT fission_chat_spend_authorizations_capability_check,
 DROP CONSTRAINT fission_chat_spend_authorizations_check;
ALTER TABLE fission_chat_spend_authorizations ADD CONSTRAINT fission_spend_stage_capability CHECK(
 (capability='video_analysis' AND stage IN ('reference-visual','reference-narrative','output-review')) OR
 (capability='transcript_proofread' AND stage='reference-review') OR
 (capability='storyboard' AND stage IN ('concept','script','audit')) OR
 (capability='video_generation' AND stage='video')),
 ADD CONSTRAINT fission_spend_video_declaration CHECK(
 (stage='video' AND video_max_clip_seconds BETWEEN 4 AND 60 AND video_quote_no_charge_sha256 ~ '^[a-f0-9]{64}$'
   AND video_max_clip_seconds IS NOT NULL AND video_quote_no_charge_sha256 IS NOT NULL) OR
 (stage<>'video' AND video_max_clip_seconds IS NULL AND video_quote_no_charge_sha256 IS NULL));
