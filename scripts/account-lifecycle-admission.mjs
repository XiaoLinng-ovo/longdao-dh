export const accountAcceptance = ['account-recovery-restore', 'account-runtime-readiness', 'account-alert-delivery', 'account-rollout-rehearsal'];
export function requiresAccountAdmission(release) {
  return release.migrations?.some(migration => migration.name === '0102_account_closure_recovery.sql') === true;
}
export function accountAdmissionBlockers(release, acceptance) {
  if (!requiresAccountAdmission(release)) return [];
  const blockers = [];
  for (const name of accountAcceptance) {
    const checks = (acceptance.checks ?? []).filter(check => check.name === name);
    const check = checks[0], proof = check?.accountEvidence;
    let valid = checks.length === 1 && check.status === 'passed' && /^[a-f0-9]{64}$/.test(check.evidenceSha256 ?? '')
      && proof?.releaseDigest === release.digest;
    if (name === 'account-recovery-restore') valid &&= proof?.status === 'passed' && proof.oldSessionDenied === true
      && proof.oldLoginDenied === true && proof.repeatableReplay === true && proof.sharedAssetAndBillingPreserved === true
      && proof.allRestoredTasksQuarantined === true && proof.mailSent === 0 && proof.paidGenerationSubmitted === 0;
    if (name === 'account-runtime-readiness') valid &&= proof?.status === 'configuration-check-passed'
      && Array.isArray(proof.blockers) && proof.blockers.length === 0 && proof.productionRuntimeVerified === true
      && proof.recovery?.status === 'recovery-check-passed' && proof.independentLedgerBackupVerified === true;
    if (name === 'account-alert-delivery') valid &&= proof?.status === 'passed' && proof.externalChannelVerified === true
      && proof.cleanupFailureVerified === true && proof.uncertainNotificationVerified === true && proof.ledgerUnavailableVerified === true;
    if (name === 'account-rollout-rehearsal') valid &&= proof?.status === 'passed' && proof.workersPausedDuringMigration === true
      && proof.oldWorkersAbsent === true && proof.sameSchemaRollbackPassed === true && proof.smokePassed === true;
    if (!valid) blockers.push('ACCOUNT_ACCEPTANCE_REQUIRED:' + name);
  }
  return blockers;
}
