# Real Native Test: 2026-11-23

## Outcome: Blocked, Not End-To-End Accepted

The formal service was already running. Local readiness passed for schema, Redis, generation worker and speech. The previous quick tunnel was unreachable; a replacement was started and verified against /api/ready, and the dynamic public origin was updated.

- Release: native-ready-20261121-v2.
- Web: http://127.0.0.1:4182.
- New public origin: https://midnight-reflect-novelty-importantly.trycloudflare.com.
- Task: dd120ecd-56f9-44e1-970c-9b871a55376c.
- One explicitly requested retry committed through the formal batch plan/commit HTTP endpoints. The plan contained exactly one generate-stage task and reused the subscription confirmation.
- Execution used the saved two-shot storyboard and first paid shot checkpoint.
- Observed transitions: queued -> running -> failed (12 percent).
- Terminal error: ORIGINAL_NATIVE_SCRIPT_MISMATCH.
- No second-shot provider job or final output asset was created. No automatic repeated retry or approval was submitted.

## Evidence

Saved first-shot narration: 运动日常，也想穿得合心意。这件男士针织长袖，先看整体，再看细节。

Real large-v3-turbo ASR: 运动日常也想穿的核心衣 这件男士针织长袖 先看整体 再看细节

A second independent blind recognition using the already-installed faster-whisper-small model also produced 核心衣, while introducing additional errors elsewhere. This corroborates the ambiguity but does not establish whether the native speech or ASR is wrong. Neither recognition received the expected script as a prompt. No human review was fabricated.

The runtime created a new exact-media/config/script-bound receipt and offered manual review. Paid first-shot identifiers and asset IDs were preserved. Task heartbeat, queue dispatch, real recognition, receipt persistence, terminal failure reporting and monitoring all executed.

## Confirmed Remaining Defects / Gaps

1. Successful automatic completion is not established: the ASR text-exact comparison still stops this real sample on the first shot. The error explicitly calls for review, but the task is represented as failed rather than awaiting review. Do not weaken factual safeguards or add a one-word allowlist based on this sample.
2. The native-speech review GET response returns a signed storage URL whose origin is http://127.0.0.1:9000. That is not reachable from a remote public user. Its video element uses the URL directly. The public manual-review playback path is therefore defective even though local users may reach it.
3. The public quick tunnel failed between sessions. Creating a replacement restores access but is not durable production ingress or automatic recovery.
4. Second-shot generation, model-wearing visuals, continuation, saved subtitles, final assembly and final original audio were not reached and remain unverified by this attempt.

## Tests And Artifacts

- Compiled formal web browser checks passed at 1440, 390 and 360 widths, with health 200, unauthenticated generation route 401 and no page errors.
- Formal supervisor status after testing: ready, workers true, public health healthy.
- Local artifacts: .local/reports/real-native-20261123/{plan,commit,latest,terminal,review,independent-asr}.json.
- Original first-shot bytes were read from existing storage to shot-1.mp4 and decoded to shot-1.wav for independent analysis; no video or speech was synthesized.
- The review JSON contains an expiring signed URL and should remain private.
- Monitoring followed the submitted task to its terminal state in the current session. No future monitoring or unattended retry is implied.
