-- Unknown provider outcomes must remain reserved until an operator reconciles them.
CREATE OR REPLACE FUNCTION billing_task_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r billing_reservations%ROWTYPE; delivered integer; amount integer; q billing_quotes%ROWTYPE;
BEGIN
  IF NEW.status=OLD.status THEN RETURN NEW; END IF;
  SELECT * INTO r FROM billing_reservations WHERE task_id=NEW.id FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW.status='queued' AND r.status<>'reserved' THEN
    RAISE EXCEPTION 'Billed task needs a new quote; create a new task';
  END IF;
  IF r.status IN ('settled','released') THEN RETURN NEW; END IF;
  IF NEW.status='succeeded' THEN
    SELECT * INTO q FROM billing_quotes WHERE id=r.quote_id;
    IF NEW.task_type IN ('frame-analysis','storyboard') THEN
      SELECT count(*) INTO delivered FROM generation_versions WHERE task_id=NEW.id
        AND origin<>'manual-edit' AND jsonb_typeof(parameters->'aiStructuredOutput')='object'
        AND parameters->'aiStructuredOutput'<>'{}'::jsonb;
      delivered := LEAST(delivered,1);
    ELSE
      SELECT count(DISTINCT asset.id) INTO delivered FROM generation_versions v
        CROSS JOIN LATERAL unnest(v.output_asset_ids) AS output(id)
        JOIN assets asset ON asset.id=output.id AND asset.workspace_id=NEW.workspace_id
        WHERE v.task_id=NEW.id AND v.origin<>'manual-edit' AND asset.asset_type='video'
          AND asset.status='ready' AND asset.deleted_at IS NULL;
    END IF;
    IF delivered=0 THEN
      UPDATE billing_reservations SET status='pending' WHERE id=r.id;
      INSERT INTO billing_ledger(organization_id,workspace_id,task_id,entry_type,reference_key,note)
        VALUES(r.organization_id,r.workspace_id,NEW.id,'pending','pending:'||r.id,'成功状态缺少可核验产物，待核对') ON CONFLICT DO NOTHING;
    ELSE
      amount := LEAST(r.max_credits,delivered*q.unit_credits);
      PERFORM billing_finish_reservation(NEW.id,amount,'按已持久化产物结算');
    END IF;
  ELSIF NEW.status IN ('failed','cancelled') THEN
    IF (NEW.status='cancelled' AND OLD.status='queued') OR NEW.error_code IN (
      'AI_PROVIDER_NOT_CONFIGURED','WORKER_INVALID_PAYLOAD','MEDIA_DEPENDENCY_UNAVAILABLE',
      'ORIGINAL_NOT_READY','SOURCE_REMIX_NOT_READY','SOURCE_VIDEO_FILE_REQUIRED',
      'VIDEO_FRAME_EXTRACTION_FAILED','AI_ANALYSIS_OUTPUT_INVALID','CREATIVE_METHOD_INVALID','SHOT_MATCH_INVALID',
      'ASYNC_UNAVAILABLE'
    ) THEN
      PERFORM billing_finish_reservation(NEW.id,0,'明确失败或排队取消，释放预占');
    ELSE
      UPDATE billing_reservations SET status='pending' WHERE id=r.id;
      INSERT INTO billing_ledger(organization_id,workspace_id,task_id,entry_type,reference_key,note)
        VALUES(r.organization_id,r.workspace_id,NEW.id,'pending','pending:'||r.id,'结果未知，保留预占等待核对') ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END $$;
