import { createHash } from 'node:crypto';

export const fissionAdmissionVersion = 3;
export const fissionAcceptance = [
  'fission-history-restore', 'fission-long-video-recovery', 'fission-tenant-facts',
  'fission-real-quality', 'fission-continuous-semantics', 'fission-cash-budget', 'fission-rollout-rollback',
  'fission-quality-resilience',
];
export function requiredFissionAdmissionVersion(release) {
  return Array.isArray(release.migrations) && release.migrations.some(item => {
    const match = /^(\d{4})_.*\.sql$/.exec(item?.name ?? '');
    return match !== null && Number(match[1]) >= 131;
  }) ? 3 : 2;
}
export function requiredFissionAcceptance(release) {
  return requiredFissionAdmissionVersion(release) === 3 ? fissionAcceptance : fissionAcceptance.slice(0,7);
}
export const fissionSpendStages = ['reference-asr', 'reference-ocr', 'reference-lookup', 'reference-review', 'reference-visual',
  'reference-narrative', 'concept', 'script', 'audit', 'video', 'speech', 'output-review'];
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const rate = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const recent = (value, now) => typeof value === 'string' && Number.isFinite(Date.parse(value))
  && Date.parse(value) <= now && now - Date.parse(value) <= 24 * 3600000;
const allTrue = (value, fields) => record(value) && fields.every(field => value[field] === true);

export function requiresFissionAdmission(release) {
  return Array.isArray(release.migrations) && release.migrations.some(migration =>
    typeof migration?.name === 'string' && /^(\d{4})_.*\.sql$/.test(migration.name)
      && Number(migration.name.slice(0, 4)) >= 103);
}

export function fissionSchemaFingerprint(release) {
  if (!Array.isArray(release.migrations) || !release.migrations.length
    || release.migrations.some(item => !record(item) || typeof item.name !== 'string' || !sha(item.sha256))
    || new Set(release.migrations.map(item => item.name)).size !== release.migrations.length) return null;
  return createHash('sha256').update(JSON.stringify(release.migrations.map(item => [item.name, item.sha256])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))).digest('hex');
}

function realQuality(proof) {
  const report = proof.evaluation;
  const gates = ['authorizedReal', 'minimum50UniqueSources', 'normalAnalysisAtLeast90Percent',
    'correctionPrecisionAtLeast99Percent', 'clearMandarinHoldoutCerAtMost5Percent',
    'zeroKnownCriticalFactViolations', 'blindPreferenceAtLeast70Percent', 'minimum50BlindAssessments',
    'everyDeliverablePairAssessed', 'completePipelineCosts', 'completeLatency',
    'declaredRiskEntityAnnotationsComplete', 'declaredEntityAssessmentsComplete', 'everyDeliverableDimensionAssessed'];
  if (!record(report) || report.version !== 1 || report.inputVersion !== 2 || !sha(report.resultFingerprint)
    || !sha(report.cohort?.fingerprint) || report.cohort?.kind !== 'authorized-real'
    || !count(report.cohort.sourceCount) || report.cohort.sourceCount < 50 || report.cohort.sourceCount > 1000
    || report.acceptance?.status !== 'provisional-targets-met' || !allTrue(report.acceptance?.gates, gates)
    || report.acceptance.productionApproval !== false || !sha(proof.authorizationEvidenceSha256)
    || !sha(proof.blindingEvidenceSha256) || !sha(proof.calibrationEvidenceSha256)
    || !allTrue(proof, ['independentReviewCompleted', 'riskCoverageReviewed', 'skipRateReviewed',
      'uncertaintyReviewed', 'costAndLatencyApproved'])) return false;
  const optimized = report.optimized, baseline = report.baseline, blind = report.blindPreference;
  return [baseline, optimized].every(run => record(run) && run.attempted === report.cohort.sourceCount
    && ['analysis', 'delivery'].every(key => record(run[key])
      && ['qualified', 'skipped', 'failed', 'unknown'].every(outcome => count(run[key][outcome]))
      && Object.values(run[key]).reduce((sum, value) => sum + value, 0) === run.attempted)
    && run.costs?.complete === true && run.costs?.unknownCharges === 0 && run.costs?.incompleteRuns === 0
    && run.latency?.known === run.attempted && run.latency?.missing === 0)
    && count(optimized.normalMaterialCount) && optimized.normalMaterialCount > 0
    && optimized.normalMaterialCount <= optimized.attempted
    && rate(optimized.normalAnalysisQualifiedRate) && optimized.normalAnalysisQualifiedRate >= .9
    && count(optimized.corrections?.adopted) && optimized.corrections.adopted > 0
    && count(optimized.corrections.correct) && count(optimized.corrections.incorrect)
    && optimized.corrections.unassessed === 0
    && optimized.corrections.correct + optimized.corrections.incorrect === optimized.corrections.adopted
    && optimized.corrections.correct / optimized.corrections.adopted >= .99
    && optimized.clearMandarinHoldout?.missing === 0 && count(optimized.clearMandarinHoldout.referenceCharacters)
    && optimized.clearMandarinHoldout.referenceCharacters > 0
    && rate(optimized.clearMandarinHoldout.characterErrorRate) && optimized.clearMandarinHoldout.characterErrorRate <= .05
    && count(optimized.facts?.qualifiedOutputs) && optimized.facts.qualifiedOutputs > 0
    && optimized.facts.qualifiedOutputs === optimized.delivery.qualified
    && optimized.facts.unassessed === 0 && optimized.facts.knownCriticalViolations === 0
    && record(blind) && count(blind.assessed) && blind.assessed >= 50 && blind.assessed <= report.cohort.sourceCount
    && count(blind.optimized) && count(blind.baseline) && count(blind.tie) && count(blind.unassessed)
    && blind.optimized + blind.baseline + blind.tie === blind.assessed
    && blind.assessed + blind.unassessed === report.cohort.sourceCount && blind.optimized / blind.assessed >= .7;
}

function cashBudget(proof) {
  if (!allTrue(proof, ['allStageDispatchEnforced', 'enterpriseAndTaskConcurrentLimits', 'unknownExecutionHeld',
    'recoverySharesBudget', 'actualOverrunsRecorded', 'invoiceAuthenticityVerified', 'refundReconciliationVerified'])
    || !sha(proof.dispatchAuditSha256) || !sha(proof.finalInvoiceEvidenceSha256)
    || !Array.isArray(proof.stages) || proof.stages.length !== fissionSpendStages.length) return false;
  return fissionSpendStages.every(stage => {
    const matching = proof.stages.filter(item => item?.stage === stage);
    if (matching.length !== 1 || !sha(matching[0].contractEvidenceSha256)) return false;
    const item = matching[0];
    return item.mode === 'billable' ? item.maximumChargeEnforced === true && item.priceVersionFrozen === true
      && item.supplierAccountFrozen === true && item.finalSettlementVerified === true
      : item.mode === 'verified-not-billable' && item.noExternalChargeVerified === true;
  });
}

function specificProof(name, proof) {
  switch (name) {
    case 'fission-quality-resilience':
      return proof.qualityResilienceVersion === 2 && proof.maxAutomaticVideoRegenerations === 0
        && proof.unknownRequestsRepeated === 0 && proof.unapprovedPaidRequests === 0
        && sha(proof.comparisonEvidenceSha256) && sha(proof.recoveryEvidenceSha256) && sha(proof.rollbackArtifactSha256)
        && allTrue(proof, ['requiredOptionalContractsVerified','legacySnapshotsUnchanged','warningsDownloadable',
          'hardErrorsNotSoftened','supplementBudgetFrozen','perShotAndTaskLimitsVerified','recoveryOwnerAndDeadlineVerified',
          'unknownMoneyHeld','independentDispatchPauseVerified','cachedResultsReadableWhilePaused',
          'mediaHashRevalidationVerified','realFalseBlockComparisonReviewed','partialSuccessVerified',
          'compatibleFallbackArtifactVerified','workerVersionRoutingVerified','restoreAndRollbackRehearsed']);
    case 'fission-history-restore':
      return proof.fromMigration === '0102_account_closure_recovery.sql'
        && allTrue(proof, ['databaseRestorePassed', 'mediaRestorePassed', 'oldPaidCheckpointsUnchanged',
          'unknownRequestsStillBlocked', 'oldSqlCompatible', 'privateCandidatesStillPrivate', 'tenantScopePreserved'])
        && proof.paidRequestsSubmitted === 0 && proof.businessRowsOverwritten === 0;
    case 'fission-long-video-recovery':
      return Array.isArray(proof.durationCases) && proof.durationCases.length === 5
        && [30, 95, 180, 300, 600].every(duration => {
          const cases = proof.durationCases.filter(item => item?.durationSeconds === duration);
          return cases.length === 1 && cases[0].coverageComplete === true && cases[0].endingEvidenceObserved === true;
        }) && allTrue(proof, ['containerToleranceVerified', 'seconds601RejectedBeforePaidRequest',
          'size250MiBBoundaryVerified', 'silenceHandled', 'boundarySpeechPreserved', 'leaseRecoveryPassed',
          'queueFairnessApproved', 'resourceLimitsApproved']) && proof.rejectedInputPaidRequests === 0;
    case 'fission-tenant-facts':
      return allTrue(proof, ['crossEnterpriseDenied', 'siblingWorkspaceDenied', 'revokedActorDenied',
        'platformAdminNotImplicitSupplier', 'sourceClaimsSeparateFromProductFacts', 'priceAndNegationNotGuessed',
        'unverifiedMemoryNotPromoted', 'failedCandidatesNotDelivered', 'noUnapprovedPaidRedo']);
    case 'fission-real-quality': return realQuality(proof);
    case 'fission-continuous-semantics':
      return proof.providerMode === 'continuous-video' && proof.samplingOnly === false
        && allTrue(proof, ['authorizedRealClips', 'actionCompletionAssessed', 'cameraDirectionAssessed',
          'crossWindowNarrativeAssessed', 'audioVisualAlignmentAssessed'])
        && count(proof.assessedClips) && proof.assessedClips >= 3
        && sha(proof.providerContractSha256) && sha(proof.annotationEvidenceSha256);
    case 'fission-cash-budget': return cashBudget(proof);
    case 'fission-rollout-rollback':
      return allTrue(proof, ['workersDrainedBeforeMigration', 'oldWorkersAbsent', 'newTasksOnly',
        'historicalSnapshotsFrozen', 'sameSchemaRollbackPassed', 'workerResumeWithoutDuplicateSubmit',
        'enterpriseAllowlistVerified', 'smallCohortApproved', 'stopThresholdsFrozen', 'browserDesktopPassed', 'browserMobilePassed'])
        && proof.destructiveSchemaDowngradePerformed === false && proof.unapprovedPaidRequests === 0
        && sha(proof.previousReleaseDigest) && proof.previousReleaseDigest !== proof.releaseDigest;
    default: return false;
  }
}

export function fissionAdmissionBlockers(release, acceptance, now = Date.now()) {
  if (!requiresFissionAdmission(release)) return [];
  const blockers = [], fingerprint = fissionSchemaFingerprint(release);
  const checks = Array.isArray(acceptance?.checks) ? acceptance.checks : [];
  for (const name of requiredFissionAcceptance(release)) {
    const matching = checks.filter(check => check?.name === name), check = matching[0], proof = check?.fissionEvidence;
    const valid = matching.length === 1 && check.status === 'passed' && sha(check.evidenceSha256)
      && record(proof) && proof.version === 1 && proof.kind === name && proof.status === 'passed'
      && sha(release.digest) && proof.releaseDigest === release.digest && fingerprint !== null
      && proof.schemaFingerprint === fingerprint && recent(proof.checkedAt, now) && specificProof(name, proof);
    if (!valid) blockers.push('FISSION_ACCEPTANCE_REQUIRED:' + name);
  }
  return blockers;
}
