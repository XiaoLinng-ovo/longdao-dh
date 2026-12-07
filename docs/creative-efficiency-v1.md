# Creative Efficiency V1

New tasks capture `creativeEfficiencyVersion: 1` with structured output and evidence
references. Set `CREATIVE_EFFICIENCY_ENABLED=false` to roll back new task creation.
Existing task inputs, receipts, unknown-execution guards and retries are unchanged.

- Audit inputs omit repeated per-shot production contexts and director prompt JSON
  only when it is identical to the structured shot plan. Free-text video prompts,
  dialogue, captions, visual claims, the creative bible and timeline remain available.
- Send the output schema once in system instructions rather than repeating it in
  user data. Reference-mode expansion uses the selected reference evidence and
  mappings without retransmitting rejected alternatives or duplicate raw context.
- Evidence IDs use a 96-bit content/task-bound fingerprint prefix. Invalid surplus
  advisory references can be discarded only when that same check still has valid
  evidence. All-invalid references never become approvals.
- A factual rejection with valid issues is reported without spending another audit
  on advisory quote metadata. `repairAction: needs-input` stops pointless rewriting
  with `FISSION_PRODUCT_EVIDENCE_REQUIRED`, naming the missing product information.
- Factual-pass copywriting and benefit suggestions are delivered with the script,
  without automatic whole-script rewrites. Reference/style connection failures and
  actual factual or execution errors are not silently approved.
- Keep concept/script budgets at 1/3. Allocate up to 3 audit attempts for each of the
  3 allowed script candidates (9 maximum), preventing competing nested retry budgets.
  This is a ceiling, not a target; ordinary success remains concept + script + audit.

No production task is resumed, paid request submitted, or product evidence invented
by this rollout. Larger content is retained in full within existing supported limits.
