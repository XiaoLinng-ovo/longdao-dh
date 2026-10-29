ALTER TABLE user_access_policies ALTER COLUMN video_generation_limit SET DEFAULT 3;

CREATE TABLE video_generation_reservations (
  task_id uuid PRIMARY KEY REFERENCES generation_tasks(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  units integer NOT NULL CHECK (units > 0),
  completed_units integer NOT NULL DEFAULT 0 CHECK (completed_units >= 0 AND completed_units <= units),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','completed','released')),
  legacy boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX video_generation_reservations_user_status ON video_generation_reservations(user_id,status);

-- Preserve historical counters and outputs; reserve unfinished legacy work only.
INSERT INTO video_generation_reservations(task_id,user_id,units,legacy)
SELECT t.id,t.created_by,
  CASE WHEN t.task_type='batch-fission' THEN GREATEST(1,(t.parameters->>'count')::integer) ELSE 1 END,true
FROM generation_tasks t JOIN memberships m ON m.user_id=t.created_by AND m.workspace_id=t.workspace_id
WHERE t.task_type IN ('product-video','batch-fission') AND t.status IN ('queued','running')
  AND m.role<>'platform_admin';

CREATE FUNCTION video_trial_duration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.task_type IN ('storyboard','product-video','batch-fission')
    AND (TG_OP='INSERT' OR NEW.status='queued')
    AND EXISTS(SELECT 1 FROM memberships WHERE user_id=NEW.created_by AND workspace_id=NEW.workspace_id AND role<>'platform_admin') THEN
    NEW.parameters := COALESCE(NEW.parameters,'{}'::jsonb) || '{"durationSeconds":5}'::jsonb;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER video_trial_duration BEFORE INSERT OR UPDATE OF status ON generation_tasks
FOR EACH ROW EXECUTE FUNCTION video_trial_duration();

CREATE FUNCTION video_trial_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p user_access_policies%ROWTYPE; r video_generation_reservations%ROWTYPE;
  requested integer; held integer; delivered integer; invalid_duration boolean; delta integer;
BEGIN
  IF NEW.task_type NOT IN ('product-video','batch-fission') OR NEW.created_by IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS(SELECT 1 FROM memberships WHERE user_id=NEW.created_by AND workspace_id=NEW.workspace_id AND role<>'platform_admin') THEN RETURN NEW; END IF;
  INSERT INTO user_access_policies(user_id) VALUES(NEW.created_by) ON CONFLICT DO NOTHING;
  SELECT * INTO p FROM user_access_policies WHERE user_id=NEW.created_by FOR UPDATE;
  SELECT * INTO r FROM video_generation_reservations WHERE task_id=NEW.id;
  SELECT COALESCE(sum(units),0) INTO held FROM video_generation_reservations
    WHERE user_id=NEW.created_by AND status='reserved' AND NOT legacy AND task_id<>NEW.id;
  IF NEW.status IN ('queued','running') THEN
    IF r.status='reserved' THEN RETURN NEW; END IF;
    IF r.status='completed' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='VIDEO_TRIAL_ALREADY_COMPLETED'; END IF;
    requested := CASE WHEN NEW.task_type='batch-fission' THEN COALESCE((NEW.parameters->>'count')::integer,1) ELSE 1 END;
    IF requested<1 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_VIDEO_COUNT'; END IF;
    IF NOT p.can_generate_video THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='VIDEO_GENERATION_DISABLED'; END IF;
    IF p.video_generation_used + held + requested > LEAST(COALESCE(p.video_generation_limit,3),3) THEN
      RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='VIDEO_GENERATION_QUOTA_EXCEEDED';
    END IF;
    INSERT INTO video_generation_reservations(task_id,user_id,units) VALUES(NEW.id,NEW.created_by,requested)
    ON CONFLICT(task_id) DO UPDATE SET status='reserved',units=excluded.units,legacy=false,updated_at=now();
  ELSIF NEW.status='succeeded' THEN
    IF r.task_id IS NULL THEN RETURN NEW; END IF;
    SELECT count(*),COALESCE(bool_or(a.duration_seconds IS NULL OR abs(a.duration_seconds-5)>0.15),false)
      INTO delivered,invalid_duration FROM assets a
    WHERE a.workspace_id=NEW.workspace_id AND a.asset_type='video' AND a.status='ready' AND a.deleted_at IS NULL
      AND a.id IN (SELECT unnest(v.output_asset_ids) FROM generation_versions v WHERE v.task_id=NEW.id AND v.origin<>'manual-edit'
        UNION SELECT NEW.output_asset_id);
    IF NOT r.legacy AND invalid_duration THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='VIDEO_TRIAL_DURATION_INVALID'; END IF;
    delta := CASE WHEN r.legacy THEN delivered-r.units ELSE GREATEST(delivered-r.completed_units,0) END;
    IF delivered>r.units OR (delta>0 AND p.video_generation_used+held+delta>LEAST(COALESCE(p.video_generation_limit,3),3)) THEN
      RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='VIDEO_GENERATION_QUOTA_EXCEEDED';
    END IF;
    IF delta<>0 THEN
      UPDATE user_access_policies SET video_generation_used=GREATEST(0,video_generation_used+delta),updated_at=now() WHERE user_id=NEW.created_by;
    END IF;
    UPDATE video_generation_reservations SET completed_units=GREATEST(completed_units,delivered),
      status=CASE WHEN delivered>0 THEN 'completed' ELSE 'released' END,legacy=false,updated_at=now() WHERE task_id=NEW.id;
  ELSIF NEW.status IN ('failed','cancelled') AND r.status='reserved' THEN
    IF r.legacy THEN
      UPDATE user_access_policies SET video_generation_used=GREATEST(0,video_generation_used-r.units),updated_at=now() WHERE user_id=NEW.created_by;
    END IF;
    UPDATE video_generation_reservations SET status='released',legacy=false,updated_at=now() WHERE task_id=NEW.id;
  END IF;
  RETURN NEW;
END $$;
-- Billing settlement runs first, preserving its financial lock order.
CREATE TRIGGER video_trial_transition AFTER INSERT OR UPDATE OF status ON generation_tasks
FOR EACH ROW EXECUTE FUNCTION video_trial_transition();

CREATE FUNCTION video_trial_output_added() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Some completion routes attach the version after updating the task status.
  UPDATE generation_tasks SET status=status WHERE id=NEW.task_id AND status='succeeded';
  RETURN NEW;
END $$;
CREATE TRIGGER video_trial_output_added AFTER INSERT OR UPDATE OF output_asset_ids ON generation_versions
FOR EACH ROW EXECUTE FUNCTION video_trial_output_added();
