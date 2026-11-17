SET search_path TO commerce, public;

-- Independent of task lifetime: retries and task deletion must not erase failures.
CREATE TABLE task_failure_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  source text NOT NULL,
  task_id text NOT NULL,
  workspace_id uuid,
  error_code text NOT NULL,
  error_message text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  exported_at timestamptz
);
CREATE INDEX task_failure_logs_pending ON task_failure_logs(occurred_at,id) WHERE exported_at IS NULL;
CREATE INDEX task_failure_logs_task ON task_failure_logs(task_id,occurred_at DESC);
CREATE INDEX task_failure_logs_retention ON task_failure_logs(exported_at) WHERE exported_at IS NOT NULL;

CREATE FUNCTION task_failure_safe_text(value text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT left(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    COALESCE(value,''),
    '(https?://|postgres(ql)?://|redis(s)?://)[^[:space:]"<>]+', '[REDACTED_URL]', 'gi'),
    '(Bearer|Basic)[[:space:]]+[A-Za-z0-9._~+/=-]+', '[REDACTED_AUTH]', 'gi'),
    'sk[-_][A-Za-z0-9_-]+', '[REDACTED_KEY]', 'gi'),
    'data:[^[:space:]]+', '[REDACTED_DATA]', 'gi'),
    '("?(api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization|cookie|session|prompt|transcript)"?[[:space:]]*[:=][[:space:]]*).*',
    '\1[REDACTED]', 'gi'),
    '[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}', '[REDACTED_EMAIL]', 'gi'), 1500)
$$;

CREATE FUNCTION capture_task_failure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  current_row jsonb := to_jsonb(NEW);
  previous_row jsonb := CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
  state_key text := CASE WHEN TG_TABLE_NAME='campaigns' THEN 'sync_status'
    WHEN TG_TABLE_NAME='platform_connections' THEN 'auth_state' ELSE 'status' END;
  failure_state text;
  workspace uuid;
  message text;
  timeout_retry boolean;
  diagnostic jsonb;
  shots jsonb;
BEGIN
  failure_state := current_row->>state_key;
  timeout_retry := TG_TABLE_NAME='generation_tasks' AND failure_state='queued'
    AND current_row->>'last_timeout_at' IS NOT NULL
    AND current_row->>'last_timeout_at' IS DISTINCT FROM previous_row->>'last_timeout_at';
  IF NOT (COALESCE(failure_state IN ('failed','dead','partial','refresh_failed'),false) OR timeout_retry) THEN RETURN NEW; END IF;
  IF NOT timeout_retry AND previous_row->>state_key=failure_state
    AND current_row->>'error_code' IS NOT DISTINCT FROM previous_row->>'error_code'
    AND current_row->>'error_message' IS NOT DISTINCT FROM previous_row->>'error_message'
    AND current_row->>'last_error' IS NOT DISTINCT FROM previous_row->>'last_error'
    AND current_row->>'attempts' IS NOT DISTINCT FROM previous_row->>'attempts'
    AND current_row->>'retry_count' IS NOT DISTINCT FROM previous_row->>'retry_count'
    AND current_row#>>'{metadata,platform,error}' IS NOT DISTINCT FROM previous_row#>>'{metadata,platform,error}'
    AND current_row#>>'{metadata,sync,error}' IS NOT DISTINCT FROM previous_row#>>'{metadata,sync,error}'
    THEN RETURN NEW;
  END IF;
  workspace := (current_row->>'workspace_id')::uuid;
  IF TG_TABLE_NAME='workflow_steps' THEN
    SELECT workspace_id INTO workspace FROM workflows WHERE id=(current_row->>'workflow_id')::uuid;
  END IF;
  message := COALESCE(current_row->>'error_message',current_row->>'last_error',
    current_row#>>'{metadata,sync,error}',current_row#>>'{metadata,platform,error}','Task failed without an error message');
  diagnostic := jsonb_strip_nulls(jsonb_build_object(
    'status',failure_state,'fromStatus',previous_row->>state_key,
    'taskType',current_row->>'task_type','stepType',current_row->>'step_type',
    'workflowId',current_row->>'workflow_id','batchId',current_row->>'batch_id',
    'productId',current_row->>'product_id','videoId',current_row->>'video_id',
    'provider',task_failure_safe_text(current_row->>'provider'),'model',task_failure_safe_text(current_row->>'model'),
    'providerRequestId',task_failure_safe_text(current_row->>'provider_request_id'),
    'progress',current_row->'progress','retryCount',current_row->'retry_count','attempts',current_row->'attempts',
    'stage',task_failure_safe_text(current_row#>>'{provider_result,metadata,progressInfo,stage}'),
    'videoStage',task_failure_safe_text(current_row#>>'{provider_result,metadata,videoAttempt,stage}'),
    'httpStatus',current_row#>'{provider_result,metadata,videoAttempt,httpStatus}',
    'upstreamCode',task_failure_safe_text(current_row#>>'{provider_result,metadata,videoAttempt,upstreamCode}'),
    'upstreamRequestId',task_failure_safe_text(current_row#>>'{provider_result,metadata,videoAttempt,upstreamRequestId}'),
    'submissionRejected',current_row#>'{provider_result,metadata,videoAttempt,submissionRejected}',
    'videoModel',task_failure_safe_text(current_row#>>'{provider_result,metadata,videoAttempt,model}'),
    'seconds',current_row#>'{provider_result,metadata,videoAttempt,seconds}',
    'size',task_failure_safe_text(current_row#>>'{provider_result,metadata,videoAttempt,size}'),
    'resolution',task_failure_safe_text(current_row#>>'{provider_result,metadata,videoAttempt,resolution}'),
    'ratio',task_failure_safe_text(current_row#>>'{provider_result,metadata,videoAttempt,ratio}'),
    'operation',task_failure_safe_text(current_row#>>'{provider_result,metadata,videoAttempt,operation}'),
    'automaticRetry',CASE WHEN timeout_retry THEN true ELSE NULL END));
  SELECT COALESCE(jsonb_object_agg(key,CASE WHEN jsonb_typeof(value)='string'
    THEN to_jsonb(task_failure_safe_text(value #>> '{}')) ELSE value END),'{}'::jsonb)
    INTO diagnostic FROM jsonb_each(diagnostic) WHERE jsonb_typeof(value) IN ('string','number','boolean');
  IF TG_TABLE_NAME='generation_tasks' THEN
    SELECT jsonb_agg(jsonb_build_object('variantIndex',variant_index,'shotIndex',shot_index,
      'providerJobId',task_failure_safe_text(provider_job_id),'assetId',asset_id) ORDER BY variant_index,shot_index)
      INTO shots FROM fission_original_shots WHERE task_id=NEW.id;
    IF shots IS NOT NULL THEN diagnostic := diagnostic || jsonb_build_object('shots',shots); END IF;
  END IF;
  INSERT INTO task_failure_logs(source,task_id,workspace_id,error_code,error_message,details)
    VALUES(TG_TABLE_NAME,NEW.id::text,workspace,
      task_failure_safe_text(COALESCE(current_row->>'error_code',CASE WHEN timeout_retry THEN 'GENERATION_TIMEOUT' END,
        upper(TG_TABLE_NAME)||'_FAILED')),task_failure_safe_text(message),diagnostic);
  RETURN NEW;
END $$;

CREATE TRIGGER generation_failure_log AFTER INSERT OR UPDATE ON generation_tasks FOR EACH ROW EXECUTE FUNCTION capture_task_failure();
CREATE TRIGGER download_failure_log AFTER INSERT OR UPDATE ON video_download_jobs FOR EACH ROW EXECUTE FUNCTION capture_task_failure();
CREATE TRIGGER collection_failure_log AFTER INSERT OR UPDATE ON buyin_collection_runs FOR EACH ROW EXECUTE FUNCTION capture_task_failure();
CREATE TRIGGER workflow_step_failure_log AFTER INSERT OR UPDATE ON workflow_steps FOR EACH ROW EXECUTE FUNCTION capture_task_failure();
CREATE TRIGGER workflow_failure_log AFTER INSERT OR UPDATE ON workflows FOR EACH ROW EXECUTE FUNCTION capture_task_failure();
CREATE TRIGGER outbox_failure_log AFTER INSERT OR UPDATE ON outbox_events FOR EACH ROW EXECUTE FUNCTION capture_task_failure();
CREATE TRIGGER campaign_failure_log AFTER INSERT OR UPDATE ON campaigns FOR EACH ROW EXECUTE FUNCTION capture_task_failure();
CREATE TRIGGER credential_failure_log AFTER INSERT OR UPDATE ON platform_connections FOR EACH ROW EXECUTE FUNCTION capture_task_failure();
