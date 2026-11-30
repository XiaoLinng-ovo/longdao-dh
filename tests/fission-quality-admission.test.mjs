import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { fissionAcceptance, fissionSpendStages, fissionAdmissionBlockers, requiresFissionAdmission,
  fissionSchemaFingerprint, requiredFissionAcceptance } from '../scripts/fission-quality-admission.mjs';
import { createRelease, hashFile } from '../scripts/production-artifacts.mjs';
import { evaluateReleaseGate, requiredAcceptance, verifyReleaseAdmission } from '../scripts/production-release-gate.mjs';

// These are declared-proof fixtures, never real acceptance evidence or permission to deploy.
const digest = 'a'.repeat(64), evidenceSha256 = 'b'.repeat(64);
const candidate = { version: 2, id: 'fission-fixture', digest,
  migrations: [{ name: '0103_reference_analysis_runtime.sql', sha256: 'c'.repeat(64) },
    { name: '0123_output_review_usage.sql', sha256: 'd'.repeat(64) }] };
const truth = names => Object.fromEntries(names.map(name => [name, true]));
function fixture(release = candidate, now = Date.now()) {
  const checkedAt = new Date(now).toISOString();
  const run = { attempted: 50, analysis: { qualified: 50, skipped: 0, failed: 0, unknown: 0 },
    delivery: { qualified: 40, skipped: 10, failed: 0, unknown: 0 },
    costs: { complete: true, unknownCharges: 0, incompleteRuns: 0 }, latency: { known: 50, missing: 0 } };
  const details = [
    { fromMigration: '0102_account_closure_recovery.sql', ...truth(['databaseRestorePassed', 'mediaRestorePassed',
      'oldPaidCheckpointsUnchanged', 'unknownRequestsStillBlocked', 'oldSqlCompatible', 'privateCandidatesStillPrivate',
      'tenantScopePreserved']), paidRequestsSubmitted: 0, businessRowsOverwritten: 0 },
    { durationCases: [30, 95, 180, 300, 600].map(durationSeconds => ({ durationSeconds, coverageComplete: true, endingEvidenceObserved: true })),
      ...truth(['containerToleranceVerified', 'seconds601RejectedBeforePaidRequest', 'size250MiBBoundaryVerified',
        'silenceHandled', 'boundarySpeechPreserved', 'leaseRecoveryPassed', 'queueFairnessApproved', 'resourceLimitsApproved']), rejectedInputPaidRequests: 0 },
    truth(['crossEnterpriseDenied', 'siblingWorkspaceDenied', 'revokedActorDenied', 'platformAdminNotImplicitSupplier',
      'sourceClaimsSeparateFromProductFacts', 'priceAndNegationNotGuessed', 'unverifiedMemoryNotPromoted',
      'failedCandidatesNotDelivered', 'noUnapprovedPaidRedo']),
    { evaluation: { version: 1, inputVersion: 2, resultFingerprint: evidenceSha256,
      cohort: { fingerprint: evidenceSha256, kind: 'authorized-real', sourceCount: 50 }, baseline: structuredClone(run),
      optimized: { ...structuredClone(run), normalMaterialCount: 50, normalAnalysisQualifiedRate: .94,
        corrections: { adopted: 100, correct: 99, incorrect: 1, unassessed: 0 },
        clearMandarinHoldout: { missing: 0, referenceCharacters: 100, characterErrorRate: .02 },
        facts: { qualifiedOutputs: 40, unassessed: 0, knownCriticalViolations: 0 } },
      blindPreference: { assessed: 50, optimized: 35, baseline: 10, tie: 5, unassessed: 0 },
      acceptance: { status: 'provisional-targets-met', productionApproval: false,
        gates: truth(['authorizedReal', 'minimum50UniqueSources', 'normalAnalysisAtLeast90Percent',
          'correctionPrecisionAtLeast99Percent', 'clearMandarinHoldoutCerAtMost5Percent', 'zeroKnownCriticalFactViolations',
          'blindPreferenceAtLeast70Percent', 'minimum50BlindAssessments', 'everyDeliverablePairAssessed',
          'completePipelineCosts', 'completeLatency', 'declaredRiskEntityAnnotationsComplete',
          'declaredEntityAssessmentsComplete', 'everyDeliverableDimensionAssessed']) } },
      authorizationEvidenceSha256: evidenceSha256, blindingEvidenceSha256: evidenceSha256, calibrationEvidenceSha256: evidenceSha256,
      ...truth(['independentReviewCompleted', 'riskCoverageReviewed', 'skipRateReviewed', 'uncertaintyReviewed', 'costAndLatencyApproved']) },
    { providerMode: 'continuous-video', samplingOnly: false, assessedClips: 3,
      ...truth(['authorizedRealClips', 'actionCompletionAssessed', 'cameraDirectionAssessed', 'crossWindowNarrativeAssessed', 'audioVisualAlignmentAssessed']),
      providerContractSha256: evidenceSha256, annotationEvidenceSha256: evidenceSha256 },
    { ...truth(['allStageDispatchEnforced', 'enterpriseAndTaskConcurrentLimits', 'unknownExecutionHeld', 'recoverySharesBudget',
      'actualOverrunsRecorded', 'invoiceAuthenticityVerified', 'refundReconciliationVerified']),
      dispatchAuditSha256: evidenceSha256, finalInvoiceEvidenceSha256: evidenceSha256,
      stages: fissionSpendStages.map(stage => ({ stage, mode: 'billable', contractEvidenceSha256: evidenceSha256,
        maximumChargeEnforced: true, priceVersionFrozen: true, supplierAccountFrozen: true, finalSettlementVerified: true })) },
    { ...truth(['workersDrainedBeforeMigration', 'oldWorkersAbsent', 'newTasksOnly', 'historicalSnapshotsFrozen',
      'sameSchemaRollbackPassed', 'workerResumeWithoutDuplicateSubmit', 'enterpriseAllowlistVerified', 'smallCohortApproved',
      'stopThresholdsFrozen', 'browserDesktopPassed', 'browserMobilePassed']),
      destructiveSchemaDowngradePerformed: false, unapprovedPaidRequests: 0, previousReleaseDigest: 'f'.repeat(64) },
  ];
  const acceptance = { checkedAt, releaseDigest: release.digest, checks: requiredFissionAcceptance(release).map((name, i) => ({
    name, status: 'passed', evidenceSha256, fissionEvidence: { version: 1, kind: name, status: 'passed',
      checkedAt, releaseDigest: release.digest, schemaFingerprint: fissionSchemaFingerprint(release), ...details[i] },
  })) };
  return { now, release, acceptance, proofs: acceptance.checks.map(check => check.fissionEvidence) };
}
const blockers = state => fissionAdmissionBlockers(state.release, state.acceptance, state.now);

test('fission migrations require all seven proofs, legacy artifacts remain unchanged', () => {
  assert.equal(requiresFissionAdmission(candidate), true);
  assert.equal(requiresFissionAdmission({ migrations: [{ name: '0102_account_closure_recovery.sql' }] }), false);
  assert.deepEqual(fissionAdmissionBlockers({ migrations: [] }, {}), []);
  assert.equal(fissionAdmissionBlockers(candidate, {}).length, 7);
  const future={migrations:[{name:'0200_future_schema.sql',sha256:evidenceSha256}]};
  assert.equal(requiresFissionAdmission(future),true);
  assert.equal(requiredFissionAcceptance(future).length,8);
  assert.deepEqual(blockers(fixture()), []);
});
test('schema fingerprint is order-independent, binds every name/hash and rejects incomplete manifests', () => {
  assert.equal(fissionSchemaFingerprint(candidate), fissionSchemaFingerprint({ migrations: [...candidate.migrations].reverse() }));
  assert.notEqual(fissionSchemaFingerprint(candidate), fissionSchemaFingerprint({ migrations: candidate.migrations.slice(0, 1) }));
  assert.equal(fissionSchemaFingerprint({ migrations: [{ name: '0103_x.sql' }] }), null);
  assert.equal(fissionSchemaFingerprint({ migrations: [candidate.migrations[0], candidate.migrations[0]] }), null);
});
test('0131+ artifacts require version3 and an eighth resilience proof, never the historical seven-proof gate', async () => {
  const release={...candidate,migrations:[...candidate.migrations,{name:'0133_output_evidence_recovery.sql',sha256:'e'.repeat(64)}]};
  const state=fixture(release),proof=state.proofs[7];
  assert.deepEqual(blockers(state),['FISSION_ACCEPTANCE_REQUIRED:fission-quality-resilience']);
  Object.assign(proof,{qualityResilienceVersion:2,maxAutomaticVideoRegenerations:0,unknownRequestsRepeated:0,unapprovedPaidRequests:0,
    comparisonEvidenceSha256:evidenceSha256,recoveryEvidenceSha256:evidenceSha256,rollbackArtifactSha256:evidenceSha256,
    ...truth(['requiredOptionalContractsVerified','legacySnapshotsUnchanged','warningsDownloadable','hardErrorsNotSoftened',
      'supplementBudgetFrozen','perShotAndTaskLimitsVerified','recoveryOwnerAndDeadlineVerified','unknownMoneyHeld',
      'independentDispatchPauseVerified','cachedResultsReadableWhilePaused','mediaHashRevalidationVerified',
      'realFalseBlockComparisonReviewed','partialSuccessVerified','compatibleFallbackArtifactVerified',
      'workerVersionRoutingVerified','restoreAndRollbackRehearsed'])});
  assert.deepEqual(blockers(state),[]);
  const report=evaluateReleaseGate(fullInput(state),state.now);assert.equal(report.fissionQualityAdmissionVersion,3);
  for(const [field,value]of [['hardErrorsNotSoftened',false],['supplementBudgetFrozen',false],['unknownRequestsRepeated',1],
    ['restoreAndRollbackRehearsed',false],['rollbackArtifactSha256','']]){
    const bad=structuredClone(state);bad.acceptance.checks[7].fissionEvidence[field]=value;
    assert.deepEqual(blockers(bad),['FISSION_ACCEPTANCE_REQUIRED:fission-quality-resilience']);
  }
  const root=await mkdtemp(join(tmpdir(),'resilience-admission-')),file=join(root,'gate.json');
  try{
    await writeFile(file,JSON.stringify({...report,fissionQualityAdmissionVersion:2}));
    await assert.rejects(verifyReleaseAdmission(release,file),/FISSION_QUALITY_ADMISSION_REQUIRED/);
    await writeFile(file,JSON.stringify(report));assert.equal((await verifyReleaseAdmission(release,file)).status,'passed');
  }finally{await rm(root,{recursive:true,force:true});}
});
test('passed labels, duplicate proof, wrong digest/schema, stale/future receipts cannot pass', () => {
  const state = fixture();
  delete state.acceptance.checks[0].fissionEvidence;
  state.acceptance.checks.push(state.acceptance.checks[1]);
  state.proofs[2].releaseDigest = 'f'.repeat(64);
  state.proofs[3].schemaFingerprint = 'f'.repeat(64);
  state.proofs[4].checkedAt = new Date(state.now - 25 * 3600000).toISOString();
  state.proofs[5].checkedAt = new Date(state.now + 1).toISOString();
  state.proofs[6].version = 0;
  assert.equal(blockers(state).length, 7);
});
for (const [index, field, value] of [[0, 'oldPaidCheckpointsUnchanged', false], [0, 'paidRequestsSubmitted', 1],
  [1, 'rejectedInputPaidRequests', 1], [2, 'platformAdminNotImplicitSupplier', false], [4, 'samplingOnly', true],
  [4, 'providerMode', 'sampled-frames'], [4, 'assessedClips', 0], [5, 'allStageDispatchEnforced', false],
  [5, 'invoiceAuthenticityVerified', false], [5, 'refundReconciliationVerified', false],
  [6, 'destructiveSchemaDowngradePerformed', true], [6, 'previousReleaseDigest', digest]]) {
  test('rejects unproven contract ' + fissionAcceptance[index] + ':' + field, () => {
    const state = fixture(); state.proofs[index][field] = value;
    assert.deepEqual(blockers(state), ['FISSION_ACCEPTANCE_REQUIRED:' + fissionAcceptance[index]]);
  });
}
test('long source proof must include every complete duration once, including ending evidence', () => {
  for (const mutate of [proof => proof.durationCases.pop(), proof => proof.durationCases[4].durationSeconds = 30,
    proof => proof.durationCases[4].endingEvidenceObserved = false]) {
    const state = fixture(); mutate(state.proofs[1]); assert.equal(blockers(state).length, 1);
  }
});
test('synthetic corpus, v1 annotations, low actual counts and missing review remain blocked despite true labels', () => {
  for (const mutate of [proof => proof.evaluation.cohort.kind = 'synthetic', proof => proof.evaluation.inputVersion = 1,
    proof => proof.evaluation.cohort.sourceCount = 49, proof => proof.evaluation.blindPreference.optimized = 34,
    proof => proof.evaluation.optimized.corrections.adopted = 0, proof => proof.evaluation.optimized.corrections.correct = 98,
    proof => proof.evaluation.optimized.normalAnalysisQualifiedRate = '0.94',
    proof => proof.evaluation.optimized.delivery.qualified = 51,
    proof => proof.evaluation.baseline.costs.complete = false, proof => proof.evaluation.optimized.latency.missing = 1,
    proof => proof.evaluation.acceptance.productionApproval = true, proof => proof.independentReviewCompleted = false,
    proof => delete proof.evaluation.acceptance.gates.declaredRiskEntityAnnotationsComplete,
    proof => proof.evaluation.optimized.facts.knownCriticalViolations = 1]) {
    const state = fixture(); mutate(state.proofs[3]); assert.equal(blockers(state).length, 1);
  }
});
test('actual v2 evaluator report maps into admission without converting provisional results into approval', async () => {
  const { evaluateFissionQuality, blindDimensionNames } = await import('../scripts/lib/fission-quality-evaluation.mts');
  const run = { analysis: 'qualified', delivery: 'qualified', transcript: 'fixture speech', elapsedMs: 1000,
    corrections: [{ adopted: true, correct: true }], charges: [{ amount: '0.1', currency: 'CNY' }],
    costComplete: true, criticalFactViolations: 0 };
  // The real-kind label is deliberately simulated; no actual source, blind vote or charge exists here.
  const corpus = { version: 2, cohortId: 'admission-fixture', authorizationRef: 'fixture-only', kind: 'authorized-real',
    frozenAt: new Date().toISOString(), baselineVersion: 'fixture-old', optimizedVersion: 'fixture-new',
    samples: Array.from({ length: 50 }, (_, i) => ({ id: 'fixture-' + i,
      sourceSha256: createHash('sha256').update('fixture-' + i).digest('hex'), durationSeconds: i ? 600 : 30,
      normalMaterial: true, tags: ['clear-mandarin-holdout'], expectedTranscript: 'fixture speech',
      baseline: structuredClone(run), optimized: structuredClone(run), blindPreference: 'optimized', entityAnnotations: [],
      blindDimensions: Object.fromEntries(blindDimensionNames.map(name => [name, 'optimized'])) })) };
  const state = fixture(); state.proofs[3].evaluation = evaluateFissionQuality(corpus);
  assert.deepEqual(blockers(state), []);
  assert.equal(state.proofs[3].evaluation.acceptance.productionApproval, false);
  corpus.kind = 'synthetic'; state.proofs[3].evaluation = evaluateFissionQuality(corpus);
  assert.deepEqual(blockers(state), ['FISSION_ACCEPTANCE_REQUIRED:fission-real-quality']);
});
test('cash acceptance requires every stage exactly once and explicit billable or proven no-charge contract', () => {
  for (const mutate of [proof => proof.stages.pop(), proof => proof.stages[0].stage = proof.stages[1].stage,
    proof => proof.stages[0].maximumChargeEnforced = false, proof => proof.stages[0].mode = 'quote-only',
    proof => proof.stages[0] = { stage: 'reference-asr', mode: 'verified-not-billable', contractEvidenceSha256: evidenceSha256 }]) {
    const state = fixture(); mutate(state.proofs[5]); assert.equal(blockers(state).length, 1);
  }
  const state = fixture(); state.proofs[5].stages[0] = { stage: 'reference-asr', mode: 'verified-not-billable',
    contractEvidenceSha256: evidenceSha256, noExternalChargeVerified: true };
  assert.deepEqual(blockers(state), []);
});
test('cash admission cannot omit the now independently billable reference lookup stage', () => {
  assert.ok(fissionSpendStages.includes('reference-lookup'));
  for (const mode of ['missing', 'duplicate', 'unverified', 'renamed']) {
    const state = fixture(), proof = state.proofs[5], lookup = proof.stages.find(item => item.stage === 'reference-lookup');
    if (mode === 'missing') proof.stages = proof.stages.filter(item => item !== lookup);
    if (mode === 'duplicate') proof.stages.push({ ...lookup });
    if (mode === 'unverified') lookup.finalSettlementVerified = false;
    if (mode === 'renamed') lookup.stage = 'reference-review';
    assert.deepEqual(blockers(state), ['FISSION_ACCEPTANCE_REQUIRED:fission-cash-budget']);
  }
});
function fullInput(state) {
  return { release: state.release, acceptance: { ...state.acceptance, checks: [...state.acceptance.checks,
    ...requiredAcceptance.map(name => ({ name, status: 'passed', evidenceSha256 }))] },
    audit: { complete: true, eligible: 1, checked: 1, checkedAt: state.acceptance.checkedAt,
      results: [{ assetId: '00000000-0000-4000-8000-000000000001', status: 'present' }] },
    preflight: { status: 'technical-preflight-passed', checkedAt: state.acceptance.checkedAt, blockers: [], runtime: { release: state.release.id } } };
}
test('full release evaluator integrates fission requirements without overriding existing failed checks', () => {
  const state = fixture(), input = fullInput(state);
  const good = evaluateReleaseGate(input, state.now);
  assert.equal(good.status, 'passed'); assert.equal(good.fissionQualityAdmission, 'passed');
  assert.equal(good.fissionQualityAdmissionVersion, 2); assert.equal(good.deploymentPerformed, false);
  input.audit.complete = false;
  const bad = evaluateReleaseGate(input, state.now);
  assert.equal(bad.fissionQualityAdmission, 'blocked'); assert.ok(bad.blockers.includes('FULL_STORAGE_AUDIT_REQUIRED'));
});
test('worker admission rejects legacy gates and wrong quality/schema versions for new fission artifacts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fission-admission-')), file = join(root, 'gate.json');
  try {
    const state = fixture(), report = evaluateReleaseGate(fullInput(state), state.now);
    for (const mutation of [{ fissionQualityAdmission: undefined }, { fissionQualityAdmissionVersion: 0 }, { fissionQualityAdmissionVersion: 1 },
      { fissionSchemaFingerprint: 'f'.repeat(64) }, { fissionQualityAdmission: 'blocked' }]) {
      await writeFile(file, JSON.stringify({ ...report, ...mutation }));
      await assert.rejects(verifyReleaseAdmission(state.release, file), /FISSION_QUALITY_ADMISSION_REQUIRED/);
    }
    await writeFile(file, JSON.stringify(report));
    assert.equal((await verifyReleaseAdmission(state.release, file)).status, 'passed');
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('worker admission expires at the oldest underlying evidence, not a new gate timestamp', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fission-admission-expiry-')), file = join(root, 'gate.json');
  try {
    const state = fixture(), input = fullInput(state), oldest = state.now - 23 * 3600000;
    state.proofs[0].checkedAt = new Date(oldest).toISOString();
    const report = evaluateReleaseGate(input, state.now);
    assert.equal(report.status, 'passed');
    assert.equal(report.fissionEvidenceValidUntil, new Date(oldest + 24 * 3600000).toISOString());
    await writeFile(file, JSON.stringify(report));
    assert.equal((await verifyReleaseAdmission(state.release, file, state.now + 3599999)).status, 'passed');
    await assert.rejects(verifyReleaseAdmission(state.release, file, state.now + 3600000), /FISSION_QUALITY_ADMISSION_EXPIRED/);
    // Changing only the outer timestamp must not renew the underlying evidence.
    await writeFile(file, JSON.stringify({...report, checkedAt: new Date(state.now + 3600000).toISOString()}));
    await assert.rejects(verifyReleaseAdmission(state.release, file, state.now + 3600000), /FISSION_QUALITY_ADMISSION_EXPIRED/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('evidence expiry includes storage, preflight and acceptance and rejects missing or enlarged worker deadlines', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fission-admission-deadline-')), file = join(root, 'gate.json');
  try {
    const state = fixture();
    for (const key of ['audit', 'preflight', 'acceptance']) {
      const input = fullInput(state), oldest = state.now - 22 * 3600000;
      input[key] = {...input[key], checkedAt: new Date(oldest).toISOString()};
      const report = evaluateReleaseGate(input, state.now);
      assert.equal(report.status, 'passed');
      assert.equal(report.fissionEvidenceValidUntil, new Date(oldest + 24 * 3600000).toISOString());
    }
    const report = evaluateReleaseGate(fullInput(state), state.now);
    for (const deadline of [undefined, null, 1, 'invalid', new Date(state.now - 1).toISOString(), new Date(state.now + 25 * 3600000).toISOString()]) {
      await writeFile(file, JSON.stringify({...report, fissionEvidenceValidUntil: deadline}));
      await assert.rejects(verifyReleaseAdmission(state.release, file, state.now), /FISSION_QUALITY_ADMISSION_EXPIRED/);
    }
    await writeFile(file, JSON.stringify(report));
    await assert.rejects(verifyReleaseAdmission(state.release, file, state.now + 24 * 3600000), /FISSION_QUALITY_ADMISSION_EXPIRED/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('gate CLI reads checksummed fission files instead of trusting inline proof, never deploys', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fission-gate-cli-'));
  try {
    for (const dir of ['server', 'web', 'scripts', 'apps/server/migrations/postgres']) await mkdir(join(root, dir), { recursive: true });
    for (const [name, text] of Object.entries({ 'server/index.js': 'export {};', 'web/index.html': '<html></html>',
      'scripts/serve-public-web.mjs': 'export {};', 'apps/server/migrations/postgres/0103_reference_analysis_runtime.sql': 'SELECT 1;' })) {
      await writeFile(join(root, name), text);
    }
    await writeFile(join(root, 'package-lock.json'), await readFile(new URL('../package-lock.json', import.meta.url)));
    const release = await createRelease({ sourceServerDir: join(root, 'server'), sourceWebDir: join(root, 'web'),
      destination: join(root, 'artifact'), id: 'fission-cli-fixture', projectRoot: root });
    const state = fixture(release), input = fullInput(state);
    for (const [index, check] of input.acceptance.checks.entries()) {
      check.evidenceFile = join(root, 'proof-' + index + '.json');
      await writeFile(check.evidenceFile, JSON.stringify(check.fissionEvidence ?? { fixture: true }));
      check.evidenceSha256 = await hashFile(check.evidenceFile);
    }
    const paths = Object.fromEntries(['audit', 'preflight', 'acceptance'].map(key => [key, join(root, key + '.json')]));
    for (const [key, path] of Object.entries(paths)) await writeFile(path, JSON.stringify(input[key]));
    const args = output => [resolve('scripts/production-release-gate.mjs'), '--manifest=' + release.manifestPath,
      ...Object.entries(paths).map(([key, path]) => '--' + key + '=' + path), '--output=' + join(root, output)];
    await promisify(execFile)(process.execPath, args('passed.json'), { windowsHide: true });
    assert.equal(JSON.parse(await readFile(join(root, 'passed.json'), 'utf8')).fissionQualityAdmission, 'passed');
    await writeFile(input.acceptance.checks[5].evidenceFile, JSON.stringify({ version: 1, status: 'passed' }));
    // Update its hash but leave the good inline proof: CLI must replace it with the actual incomplete file.
    input.acceptance.checks[5].evidenceSha256 = await hashFile(input.acceptance.checks[5].evidenceFile);
    await writeFile(paths.acceptance, JSON.stringify(input.acceptance));
    await assert.rejects(promisify(execFile)(process.execPath, args('blocked.json'), { windowsHide: true }), error => error.code === 2);
    const blocked = JSON.parse(await readFile(join(root, 'blocked.json'), 'utf8'));
    assert.deepEqual(blocked.blockers, ['FISSION_ACCEPTANCE_REQUIRED:fission-cash-budget']);
    assert.equal(blocked.deploymentPerformed, false);
    await writeFile(input.acceptance.checks[0].evidenceFile, '{}');
    await assert.rejects(promisify(execFile)(process.execPath, args('checksum.json'), { windowsHide: true }), error => error.code === 1);
    await assert.rejects(readFile(join(root, 'checksum.json')), /ENOENT/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
