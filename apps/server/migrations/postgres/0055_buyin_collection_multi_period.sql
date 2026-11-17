SET search_path TO commerce, public;

-- Existing schedules were created while one run represented one leaderboard
-- window. Upgrade them to refresh both independent 7-day and 30-day snapshots.
UPDATE buyin_collection_schedules
SET config=(config - 'timeRange') || jsonb_build_object('timeRanges', jsonb_build_array('3', '4')),
    updated_at=now()
WHERE NOT (config ? 'timeRanges');
