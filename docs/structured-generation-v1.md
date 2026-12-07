# Structured Generation V1

## Scope

This increment implements the structured-generation foundation and subsequent contract,
evidence-reference and recovery-diagnostics batches:

- One conservative JSON decoder, typed response failures, and immutable Ajv validation.
- A versioned fact/creative audit contract, shared by prompt, protocol and server validation.
- Audit-only format recovery, within the existing three-audit-request journal budget per variant.
- Pending scripts remain saved before audit; audit errors do not enter script-rewrite feedback.
- Explicit per-connection protocol capabilities, without probing or automatic downgrade requests.
- Complete canonical model-draft contracts for reference/ordinary concepts and scripts.
- Server-owned evidence IDs for creative, reference-adaptation and required-benefit audits.
- Read-only recovery diagnostics backed by persisted creative-request receipts and script checkpoints.

It does not implement a new user-authorized budget replenishment operation. Confirmation-only
audits retain their existing single-call behavior until they have their own persisted spend journal.
Reference-observation quotes in concept analysis retain their existing attributed-quote format;
the new evidence catalog covers audits of the current generated script, not source-video analysis.

## Rollout and Compatibility

New creative task snapshots capture `structuredOutputVersion: 1`. Set
`STRUCTURED_GENERATION_ENABLED=false` to omit it from future tasks. Existing tasks and confirmed
scripts are not upgraded. Boundary-only repairs inherit the source version, not the current default.
New snapshots additionally capture `generationContractVersion: 1` and `evidenceReferenceVersion: 1`.
Their independent rollback switches are `STRUCTURED_GENERATION_CONTRACTS_ENABLED=false` and
`STRUCTURED_GENERATION_EVIDENCE_ENABLED=false`. The parent structured-generation switch disables
both for future tasks. Unsupported versions/dependencies stop before model dispatch; existing
version-1 quote-only tasks never acquire the evidence-ID contract implicitly.

An unknown connection defaults to text protocol with local contract validation. Administrators may
set `AI_STRUCTURED_OUTPUT_POLICIES` to a JSON array of exact connection/model matches, for example:

```json
[{"baseUrl":"https://gateway.example/v1","model":"verified-model","mode":"json_schema"}]
```

Modes are `text`, `json_object`, and `json_schema`. Enable a mode only after validating support
using the gateway's documentation or an explicitly authorized test. `json_schema` sends strict
schema output for contract-bearing audits, and JSON mode for JSON tasks without a full contract.
Contract-bearing concept/script calls also use the configured schema mode. There is no automatic
capability probe, schema-mode fallback POST or budget increase.
Capability policy participates in the provider cache fingerprint. No task prompt can enable it.

## Invariants

- Preserve the raw response and provider receipt, even when JSON or schema validation fails.
- Remove only an unambiguous complete JSON code fence; do not scrape brace ranges or repair text.
- Do not coerce types, insert defaults, remove fields, or fabricate missing approval decisions.
- Keep factual/script semantic checks after schema validation: valid shape is not valid content.
- Missing audit dimensions, schema errors, invalid quotes, and known truncated output may retry
  only the audit, at most twice after the initial call. Every repair includes its attempt number
  and structured error paths so journal request hashes remain distinct and replayable.
- Appearance adjustment re-audits share the same local call limit; all persisted audit calls also
  share the existing per-variant journal budget with creative optimization. No nested extra budget.
- Unknown execution, provider timeout, refusal, dispatch pause, and journal exhaustion stop rather
  than automatically resubmitting. A known factual failure still requires script correction.
- Never automatically regenerate paid video or treat an incomplete audit as approved.

## Failure Codes

| Code | Meaning | Recovery |
| --- | --- | --- |
| AI_OUTPUT_JSON_INVALID | Received content is not unambiguous JSON | Bounded stage-specific repair |
| AI_OUTPUT_SCHEMA_INVALID | Parsed object violates the output contract | Bounded stage-specific repair |
| AI_OUTPUT_TRUNCATED | Provider explicitly reports length termination | Bounded stage-specific repair |
| AI_OUTPUT_REFUSED | Refusal or content filter | Stop; no automatic retry |
| AI_OUTPUT_CONTRACT_INVALID | Local schema is invalid | Stop before dispatch |
| FISSION_AUDIT_FORMAT_INVALID | Audit format repair limit reached | Preserve pending script and receipts |
| FISSION_AUDIT_RECOVERY_EXHAUSTED | Shared adjustment/format call limit reached | Preserve pending script and receipts |

Retrying the same task reuses saved receipts. It does not reset paid budgets or grant new POSTs.
If a model persistently returns malformed output and all budget is consumed, an administrator must
diagnose it; a fresh paid allowance must never be inferred from a format error or refresh.

## Model Draft Contracts

`creative-output-contracts.ts` defines explicit schemas rather than inferring enums or required
fields from illustrative prompt examples. Reference concepts still require three alternatives,
attributed mechanisms, per-product decisions and selection reasoning. Ordinary concepts retain
their scores for ranking. Concept calls keep the one-request budget; schema errors do not silently
buy another concept request.

Script contracts cover director and non-director drafts, single and batch envelopes, reference
timeline traces, production documents, content adaptation, and boundary-only repair. The prompt,
provider protocol and immutable local validator share the same schema. Director drafts return
`shotPlan` as the sole execution source; the server compiles outer visual/prompt/spoken fields.
Production props, character appearance, interactions and continuity decisions remain expressible.
Document revisions, product snapshots, review decisions and execution manifests are server-owned,
not copied back by the model. Boundary-only repair inherits protected production documents.

Optional advisory text may be empty, advisory arrays may be empty, and absent interactions or
extra continuity states may be null. A valid schema does not bypass factual checks, action/time
coverage, product references, user intent, expressive quality or reference-adaptation semantics.
Script structural/semantic repair stays within the existing initial-plus-two request budget.

## Audit Evidence Catalog

`audit-evidence-catalog.ts` builds IDs from the current validated execution text, script fingerprint
and server-owned task lineage. Evidence includes actual shot and story-timeline fields, not product
briefs, warnings, creative explanations or previous review metadata. Long fields are split into
contiguous excerpts of at most 400 characters; only newline conventions are normalized.

Creative/reference audit evidence arrays contain IDs. Required-benefit evidence contains
`{evidenceId}` and can reference only eligible shot voiceover/subtitle/visual entries. The server
resolves quotes and field/shot positions before running existing semantic validators and storing
the human-readable report. Unknown, stale-script, foreign-lineage and ineligible-field IDs cause
audit-only format recovery; no missing approval is synthesized.

Before the first audit dispatch the worker persists `auditEvidenceScope` alongside the pending
script. A user-confirmed copied retry inherits that checkpoint and catalog scope along with paid
receipts. Replaying its audit therefore reuses the same journal hash rather than posting again.
Independently created tasks have separate scopes. Appearance adjustments rebuild the catalog
against the changed script and share the same audit-call cap.

## Recovery Diagnostics

The existing platform-admin diagnostics detail now displays retained pending scripts, saved
reviewed variants, the latest recorded audit-recovery attempt, and per-variant concept/script/audit
used/maximum call counters, failed responses, provider-format errors, unknown execution and bounded
structural paths. Counters come from `generation_creative_requests`, so retries and refreshes do not
reset them. The latest recovery event also covers server-side evidence failures whose upstream
response was syntactically valid; it is not inferred from provider failure counts.

The endpoint preserves platform-admin authorization and workspace/task receipt scoping. It exposes
no raw prompts, script text, provider payloads, issue messages, credentials or model charges.
It neither submits generation nor offers an implicit budget reset. Existing tasks without receipts
remain readable. No database migration is required for these batches.

## Verification

Unit tests cover immutable schema validation, ambiguous JSON, escaped text, capability selection,
refusal/truncation classification, audit-only repair, script checkpoints, legacy behavior and bounds.
The disposable-database journal test verifies failed/successful audit receipts, two distinct repair
hashes and zero new provider calls when replayed. No test sends a real paid model request.
Additional coverage includes all 16 script-contract combinations, reference concept-to-script
composition, execution projection, action-coverage semantics, evidence scope/field isolation,
evidence-ID receipt reuse across copied retries, authorized redacted diagnostic responses, and UI
budget/checkpoint states. Browser-level and real paid-provider acceptance are not implied by these
offline/component/local-HTTP checks.
