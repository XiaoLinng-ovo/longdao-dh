SET search_path TO commerce, public;

ALTER TABLE enterprise_speech_jobs DROP CONSTRAINT enterprise_speech_jobs_status_check;
ALTER TABLE enterprise_speech_jobs ADD CONSTRAINT enterprise_speech_jobs_status_check
  CHECK(status IN ('queued','running','succeeded','failed','unknown-execution'));
CREATE INDEX enterprise_speech_jobs_unresolved
  ON enterprise_speech_jobs(workspace_id,operation,request_key)
  WHERE status='unknown-execution';

-- Old workers must not free uncertain usage or admit work using an outdated sum.
CREATE FUNCTION enforce_speech_quota_holds() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  policy enterprise_speech_policies%ROWTYPE;
  used bigint;
  quota_limit integer;
  pending_total bigint;
  pending_own bigint;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF OLD.status='running' AND NEW.status='failed' AND OLD.lease_until<now() THEN
      NEW.status:='unknown-execution';
      NEW.finished_at:=NULL;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status<>'queued' THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(86718671);
  SELECT * INTO policy FROM enterprise_speech_policies WHERE organization_id=NEW.organization_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SPEECH_QUOTA_POLICY_REQUIRED'; END IF;
  IF NEW.period<>date_trunc('month',now())::date THEN RAISE EXCEPTION 'SPEECH_QUOTA_PERIOD_INVALID'; END IF;
  quota_limit:=CASE NEW.operation WHEN 'asr' THEN policy.asr_seconds WHEN 'ocr' THEN policy.ocr_seconds ELSE policy.tts_characters END;
  SELECT coalesce(sum(units),0) INTO used FROM enterprise_speech_jobs
    WHERE organization_id=NEW.organization_id AND operation=NEW.operation AND period=NEW.period
      AND status IN ('queued','running','succeeded','unknown-execution');
  IF NOT policy.enabled OR used+NEW.units>quota_limit THEN RAISE EXCEPTION 'SPEECH_QUOTA_EXCEEDED'; END IF;
  SELECT count(*),count(*) FILTER(WHERE organization_id=NEW.organization_id) INTO pending_total,pending_own
    FROM enterprise_speech_jobs WHERE status IN ('queued','running','unknown-execution');
  IF pending_total>=200 OR pending_own>=20 THEN RAISE EXCEPTION 'SPEECH_QUEUE_FULL'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER enterprise_speech_quota_holds
  BEFORE INSERT OR UPDATE ON enterprise_speech_jobs FOR EACH ROW EXECUTE FUNCTION enforce_speech_quota_holds();
