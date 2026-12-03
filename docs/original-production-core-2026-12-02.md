# Original production core (2026-12-02)

## Scope

New storyboard requests require creativeBible and storyTimeline before shots. Existing saved storyboards without these documents retain their legacy execution path. Missing documents on new generation trigger the existing bounded script retry policy, not a paid video regeneration.

The bible supplies the canonical visual anchor and named environment layouts, lighting and characters. The timeline uses absolute half-open ranges in seconds, covers the complete film, binds used product facts to actions and visible evidence, and maps editorial beats onto legal provider clip durations. Each beat is at most three seconds. It does not imply a new provider request per beat.

ProductBrief remains server-authoritative. LLM-provided product snapshots or asset approvals are not trusted. Asset metadata is not fabricated; existing authorized product references are used by the video service. These changes do not add provider capabilities or shared visual reference image generation.

## Video prompt format

For production-enabled shots, originalShotPrompt returns:

1. [全局视觉锚点] followed by the bible anchor.
2. [环境布局] followed by the selected environment layout.
3. Existing JSON shot instructions, plus local action beats, current environment and active characters.
4. The required mobile-camera/action/natural-light/background suffix.

This is text containing a JSON body, not a standalone JSON document. The provider adapter forwards it unchanged. Native spokenScript remains isolated from directions. Legacy prompts remain standalone JSON to preserve saved paid-request identities.

## Continuity fallback

Missing or malformed optional contracts are normalized into one boundary contract per neighboring clip. Nested descriptive omissions use preceding compatible state, then the current bible and beat defaults. Different scenes and absent characters do not inherit stale identities. IDs, clip references, beat references and boundary clocks are always derived from the current plan; they are never copied from a preceding boundary.

Product fact references, timeline gaps/overlaps, missing core environment layout, unsupported environment/character references and missing selling-point evidence remain blocking. Fallback does not approve unsupported claims, add authorization or submit extra paid generation.

## Verification

Regression tests cover generation schema and retry feedback, save/parse round trips, native/silent prompt prefixes and suffixes, local HTTP adapter forwarding, nested continuity omissions, scene/person changes and retained core validation. No paid model calls or production task reruns are part of this change.

