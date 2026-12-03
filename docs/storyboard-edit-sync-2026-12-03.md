# Storyboard edit synchronization

## Scope

- Draft PATCH compares the submitted edit against the persisted draft, or the latest generated storyboard for the first edit. Existing item revision checks and execution locks remain in force.
- Structured director edits update only changed action/state/camera fields on intersecting absolute timeline ranges. Cross-clip beats are split without changing request durations or request count. Other beat details, identities and global anchors are preserved.
- Free-form scene edits are saved for review rather than guessed into multiple actions. The editor exposes timed beat visuals, actions, opening/ending states and framing. Editing these beats derives the legacy shot display and execution fields.
- Dependent production contexts are discarded and rebuilt by normal plan validation. Coverage references and continuity defaults are refreshed. Inherited openings follow changed endings; explicit continuity states are retained with a review reminder and editable controls.
- Review reminders cannot be removed simply by resubmitting an empty reminder list. Draft saving remains available; contradictory drafts cannot be confirmed for paid submission.
- Saving invalidates confirmation using existing revision/token behavior. Compilation without an edit baseline does not rewrite historical timelines, paid snapshots, checkpoints or request hashes. No paid regeneration is triggered.

## Related stale limits

- Reading validation now shares the video capability envelope instead of rejecting all clips above 12 seconds. Model-specific request validation still decides legal durations.
- The director editor no longer limits a clip to four editorial actions. Editorial beats remain independent from provider requests.

## Verification

- `tests/storyboard-edit-sync.test.mts`: final prompt actions, local field preservation, inherited/custom boundary states, cross-clip IDs, missing continuity fields, variant isolation, idempotence and duration checks.
- `FissionTasks.test.tsx`: editable timed beats and preservation of timeline metadata during save.
- `fission-batches-render.integration.test.mts`: actual draft PATCH, first-edit baseline, pending review, stale revision rejection, resolving edits, confirmation invalidation and mocked generation/resume flow.
- No live model requests or production deployment are part of this repair verification.
