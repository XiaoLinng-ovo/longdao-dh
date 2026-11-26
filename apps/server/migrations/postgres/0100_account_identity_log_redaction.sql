SET search_path TO commerce, public;

-- The failure trigger uses this function directly; keep its policy aligned with the file writer.
CREATE OR REPLACE FUNCTION task_failure_safe_text(value text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT left(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    COALESCE(value,''),
    '(https?://|postgres(ql)?://|redis(s)?://)[^[:space:]"<>]+', '[REDACTED_URL]', 'gi'),
    '(Bearer|Basic)[[:space:]]+[A-Za-z0-9._~+/=-]+', '[REDACTED_AUTH]', 'gi'),
    'sk[-_][A-Za-z0-9_-]+', '[REDACTED_KEY]', 'gi'),
    'data:[^[:space:]]+', '[REDACTED_DATA]', 'gi'),
    '("?(api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization|cookie|session|prompt|transcript|verification[_-]?code|otp|phone|display[_-]?name)"?[[:space:]]*[:=][[:space:]]*).*',
    '\1[REDACTED]', 'gi'),
    '[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}', '[REDACTED_EMAIL]', 'gi'), 1500)
$$;
