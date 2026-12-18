# Registration and Platform Administration

## Access

- Open `/` and select the registration tab. Email and a password of at least eight characters are required; no verification or invitation code is needed.
- New users receive the `brand_operator` role and their own workspace.
- Platform administrators can open `/platform-admin` from the navigation.
- The local seed account is `admin@longdao.local` with password `admin123`. Change it in account settings before exposing this installation publicly.

## User Controls

- Suspend an account or disable platform access to revoke its active sessions immediately. Reactivation requires a fresh login.
- Disable video generation to block new video workflows and retry/start commands.
- New non-admin accounts receive three successful video workflows. Frame analysis and storyboards do not consume video units. Each successfully delivered ready video consumes one unit; batches count individual videos.
- Queued/running video tasks reserve slots atomically. Failures, timeouts, cancellation, and successful states without valid video outputs release their slots without consuming successful usage. Replaying completion does not charge twice; retries must reacquire a slot.
- Ordinary accounts have only the 5-second duration option, enforced by task snapshots, rendering and delivery validation. Their effective cap is the lower of the configured quota and three; blank uses three, zero blocks generation. Platform administrators are exempt from trial count and duration restrictions.
- Newly registered zero-credit trial accounts can complete the free workflow even though the paid subscription field is expired. This does not create credit grants or modify existing paid/gifted billing, financial ledgers or suspension controls.
- The fee center shows successful usage, in-progress reservations, remaining slots and duration. Historical media, configuration and counters are not reset by the migration. Legacy in-progress submitted charges are reconciled when those tasks finish.
- The current administrator cannot suspend their own account or disable their own platform access.

## Models by Capability

Open the administrator console at `/platform-admin`. Each capability has an independent Base URL, model ID, API key, and enable switch:

| Capability | Adapter / requirements |
| --- | --- |
| Storyboard scripts | Chat Completions |
| Video AI analysis | Chat Completions with image input; sampled video frames are sent, not a native video file |
| Video generation | Asynchronous Videos API, product image reference, polling and authenticated content download |
| Transcription | Audio Transcriptions, verbose_json with segment timestamps |
| Speech synthesis | Audio Speech returning WAV; voice ID is configurable separately |
| Transcript proofreading | Chat Completions |

- Enabled capability configurations apply to every user, including newly registered workspaces. This is platform-wide allocation, not per-user model assignment.
- Each capability lists enabled, non-deleted AI connections from the administrator's current workspace. Unsaved capability forms preselect the effective workspace chat, video, or audio connection; transcription and speech retain their separate model IDs and speech voice. Existing saved platform settings are never overwritten by these suggestions.
- The sharing checkbox is off by default. Selecting a connection only changes the draft; save explicitly to publish its URL, model, voice, and server-side credential snapshot. Re-select and save the connection to import later credential changes. Refresh reloads the available connections, without automatically enabling sharing.
- Imported credentials are resolved and scoped on the server, never returned to the browser. Disabled, deleted, foreign-workspace, missing-key, and address-changed sources are rejected. The source workspace settings are not modified.
- Dedicated text capability configuration takes priority, followed by the general text fallback, then the workspace chat configuration. Speech and video fall back to their existing workspace settings, not the general text model.
- Different vendors are supported only when their endpoints implement the indicated compatible protocol. Native vendor APIs require a separate adapter; a different model ID alone cannot convert their protocol.
- Credentials stay on the server. Administrator APIs return masked keys only; ordinary users receive effective model names without keys.
- Leave the API key blank to retain its existing value. Disable a capability to restore its defined fallback without deleting its key.
- Platform-managed model fields in the fission panels are read-only. Video aspect ratio and duration remain separately configurable by administrators. Workspace fallback settings are preserved.
- Connection checks do not run paid inference. Remote speech configuration is explicitly marked unverified until an administrator initiates the speech test, which may incur provider charges.

## Verification

Run `node --env-file=.env --import tsx --test tests/platform-admin.integration.test.mts tests/platform-ai-capabilities.integration.test.mts` from the repository root. The suite uses a disposable PostgreSQL database and a local model stub, not a paid external model.

## Error monitoring center

Platform administrators can open `/platform-admin/error-monitor`. The server also enforces this role on `GET /api/v1/platform/error-monitor`; a tenant administrator or an ordinary workspace member receives `403 PLATFORM_ADMIN_REQUIRED`, even when calling the endpoint directly.

The center combines the structured `platform_monitor_events` journal with the existing `task_failure_logs` journal. It can filter by time range, category, severity, module, error code, task ID, video ID, request ID, and remote-browser session ID. Each entry contains a stage, safe numeric/state evidence, a conclusion, and a bounded troubleshooting suggestion.

The six categories are `api`, `business`, `browser`, `environment`, `file`, and `alert`. The Buyin collector records preview readiness, download events, file verification, media and storage stages, database binding, browser-window metrics, collector exits, remote desktop disconnect reasons, runtime versions, disk space, and CDP health. Secrets, cookies, signed URLs, page content, media URLs, and raw upstream responses are excluded by field allowlists.

Deployments must apply migration `0142_platform_monitoring.sql` before starting the new API image. The API runs an environment sweep every minute while the database is configured. It records startup, dependency recovery, service-unavailable transitions, low collector disk space, task timeouts, and three consecutive failed runs or failed videos within a run. These are in-app alerts, not external notifications. Information events are retained for 7 days; warnings and errors for 30 days. The existing task failure journal keeps its own retention policy.

During a database outage, structured events fall back to a private spool (`PLATFORM_MONITOR_SPOOL_DIR`, 20 MiB target) on the existing API runtime volume and are replayed by ID when the database is available. If disk writes fail, or the queue reaches capacity, check the API container logs. A forced process kill can still lose pending in-memory events. Monitoring does not modify download ownership checks or upload decisions.
