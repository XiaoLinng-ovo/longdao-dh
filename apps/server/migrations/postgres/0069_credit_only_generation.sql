-- Retire automatic trials without changing historical outputs or financial balances.
DROP TRIGGER IF EXISTS video_trial_duration ON generation_tasks;
DROP TRIGGER IF EXISTS video_trial_transition ON generation_tasks;
DROP TRIGGER IF EXISTS video_trial_output_added ON generation_versions;
DROP FUNCTION IF EXISTS video_trial_duration();
DROP FUNCTION IF EXISTS video_trial_transition();
DROP FUNCTION IF EXISTS video_trial_output_added();
ALTER TABLE user_access_policies ALTER COLUMN video_generation_limit SET DEFAULT 0;
UPDATE video_generation_reservations SET status='released',updated_at=now() WHERE status='reserved';
UPDATE billing_plans SET name='按量账户' WHERE code='trial';

-- Only assign ownership when there is one unambiguous non-platform member.
INSERT INTO billing_accounts (organization_id, owner_user_id, plan_code, subscription_until)
SELECT w.organization_id, min(m.user_id::text)::uuid, 'trial', now()
FROM workspaces w JOIN memberships m ON m.workspace_id=w.id
WHERE m.role <> 'platform_admin'
GROUP BY w.organization_id
HAVING count(DISTINCT m.user_id)=1 AND bool_or(m.role IN ('brand_operator','creator','agency_operator'))
ON CONFLICT (organization_id) DO NOTHING;
