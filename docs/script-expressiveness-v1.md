# Script Expressiveness V1

## Default Creation Policy

Preserving product facts, selling points and user intent does not restrict visual creativity. New creative tasks default to high-motion, fast-paced, linked actions unless the user's saved creative instructions explicitly request a different pacing style. Static or slow-panning shots longer than three seconds are prohibited by the default prompt.

The production example and director action example reflect that default. Creative beats are independent of video-generation clips: multiple beats may be executed in a single model-supported clip. No unsupported durations, playback acceleration or extra factual claims are introduced.

## Hard Script Gate

`scriptExpressivenessVersion: 1` is captured on new task creation with the creative-policy snapshot and retained by child generation tasks. Existing tasks and confirmed versions are not upgraded or silently rewritten. The existing `REFERENCE_ADAPTATION_ENABLED=false` rollback disables this new-creation snapshot as well.

Before factual audit and again before selecting or saving an audited draft:

- Require at least `ceil(totalDurationSeconds / 3)` actual adjacent framing changes in `storyTimeline.beats.camera.framing`. The opening frame is not a change. Repeated framing and framing names listed in prose do not count. A 15-second plan therefore needs at least five changes, or six beats.
- Reject affirmative slow/static instructions such as `缓慢`, `静止`, `停顿`, `定格` in visual, action and camera fields. Spoken dialogue and delivery pauses are not visual violations. Negated instructions such as `不要缓慢展示` are excluded.
- Reject structured slow camera plans exceeding three seconds.
- Only trusted user/system creative instructions can explicitly override default pacing. Model-generated styles cannot grant themselves an exemption.

Failures use `SCRIPT_EXPRESSIVENESS_FAILED` with a `表现力不合格` explanation, including observed and required changes. The existing bounded script retry loop sends that explanation back to the model: one initial attempt plus at most two repairs. A failing draft cannot become a usable fallback or checkpoint. Exhaustion reports failure instead of publishing a weak draft or endlessly retrying.

## Verification Boundary

This is a script-level rule, not a pixel-level guarantee that a video model executes every requested action. It does not automatically regenerate paid video outputs, alter delivery quality settings, rewrite manually confirmed scripts or mutate historical tasks.
