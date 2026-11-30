import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { verifyRelease, hashFile } from './production-artifacts.mjs';
import { accountAcceptance, accountAdmissionBlockers, requiresAccountAdmission } from './account-lifecycle-admission.mjs';
import { fissionAcceptance, fissionAdmissionBlockers, requiresFissionAdmission, fissionSchemaFingerprint, requiredFissionAdmissionVersion } from './fission-quality-admission.mjs';

export const requiredAcceptance = ['web-tests', 'server-tests', 'typecheck', 'browser-desktop', 'browser-mobile',
  'failure-feedback', 'upload-retry', 'permissions', 'database-restore', 'media-restore', 'rollback-rehearsal'];
export function evaluateReleaseGate({ release, audit, preflight, acceptance }, now = Date.now()) {
  const blockers = [];
  const recent = date => Number.isFinite(Date.parse(date)) && now - Date.parse(date) >= 0 && now - Date.parse(date) <= 24 * 3600000;
  if (release.version !== 2 || !release.digest) blockers.push('VERIFIED_ARTIFACT_REQUIRED');
  if (!audit.complete || audit.checked !== audit.eligible || !audit.eligible || !recent(audit.checkedAt)) blockers.push('FULL_STORAGE_AUDIT_REQUIRED');
  const results = audit.results ?? [];
  if (!Number.isSafeInteger(audit.eligible) || audit.eligible < 1 || !Number.isSafeInteger(audit.checked)
    || results.length !== audit.checked || new Set(results.map(item=>item.assetId)).size !== results.length
    || results.some(item => typeof item.assetId !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.assetId) || item.status !== 'present')) blockers.push('STORAGE_OBJECTS_NOT_HEALTHY');
  if (preflight.status !== 'technical-preflight-passed' || preflight.blockers?.length || !recent(preflight.checkedAt)) blockers.push('TECHNICAL_PREFLIGHT_NOT_PASSED');
  if (preflight.runtime?.release !== release.id) blockers.push('CANDIDATE_RUNTIME_RELEASE_MISMATCH');
  if (acceptance.releaseDigest !== release.digest || !recent(acceptance.checkedAt)) blockers.push('ACCEPTANCE_NOT_BOUND_TO_ARTIFACT');
  const checks = acceptance.checks ?? [];
  for (const name of requiredAcceptance) {
    const matching = checks.filter(check => check.name === name);
    if (matching.length !== 1 || matching[0].status !== 'passed' || !matching[0].evidenceSha256?.match(/^[a-f0-9]{64}$/)) blockers.push('ACCEPTANCE_REQUIRED:' + name);
  }
  blockers.push(...accountAdmissionBlockers(release, acceptance));
  blockers.push(...fissionAdmissionBlockers(release, acceptance, now));
  const fissionEvidenceTimes = requiresFissionAdmission(release) ? [audit.checkedAt, preflight.checkedAt, acceptance.checkedAt,
    ...checks.filter(check => fissionAcceptance.includes(check.name)).map(check => check.fissionEvidence?.checkedAt)].map(Date.parse) : [];
  const fissionEvidenceValidUntil = fissionEvidenceTimes.length && fissionEvidenceTimes.every(Number.isFinite)
    ? new Date(Math.min(...fissionEvidenceTimes) + 24 * 3600000).toISOString() : null;
  return { checkedAt: new Date(now).toISOString(), release: release.id, releaseDigest: release.digest,
    ...(requiresAccountAdmission(release) ? { accountLifecycleAdmission: blockers.length ? 'blocked' : 'passed' } : {}),
    ...(requiresFissionAdmission(release) ? { fissionQualityAdmission: blockers.length ? 'blocked' : 'passed',
      fissionQualityAdmissionVersion: requiredFissionAdmissionVersion(release), fissionSchemaFingerprint: fissionSchemaFingerprint(release), fissionEvidenceValidUntil } : {}),
    status: blockers.length ? 'blocked' : 'passed', blockers, deploymentPerformed: false,
    limits: ['Local evidence is not a signed attestation.', 'This command never migrates, stops, deploys or restores production.'] };
}
export async function verifyReleaseAdmission(release, gatePath, now = Date.now()) {
  if(!gatePath)throw Error('MATCHING_RELEASE_GATE_REQUIRED');
  const report=JSON.parse(await readFile(gatePath,'utf8'));
  if(report.status!=='passed'||report.release!==release.id||report.releaseDigest!==release.digest
    || !Array.isArray(report.blockers)||report.blockers.length||!Number.isFinite(Date.parse(report.checkedAt))||Date.parse(report.checkedAt)>now)throw Error('MATCHING_RELEASE_GATE_REQUIRED');
  if(requiresAccountAdmission(release) && report.accountLifecycleAdmission!=='passed')throw Error('ACCOUNT_LIFECYCLE_ADMISSION_REQUIRED');
  if(requiresFissionAdmission(release) && (report.fissionQualityAdmission!=='passed'
    || report.fissionQualityAdmissionVersion!==requiredFissionAdmissionVersion(release) || !report.fissionSchemaFingerprint
    || report.fissionSchemaFingerprint!==fissionSchemaFingerprint(release)))throw Error('FISSION_QUALITY_ADMISSION_REQUIRED');
  if(requiresFissionAdmission(release) && (!Number.isFinite(now)
    || typeof report.fissionEvidenceValidUntil!=='string' || !Number.isFinite(Date.parse(report.fissionEvidenceValidUntil))
    || Date.parse(report.fissionEvidenceValidUntil)<=now
    || Date.parse(report.fissionEvidenceValidUntil)>Date.parse(report.checkedAt)+24*3600000
    || now-Date.parse(report.checkedAt)>24*3600000))throw Error('FISSION_QUALITY_ADMISSION_EXPIRED');
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const entries = process.argv.slice(2).map(arg => {
      const match = /^--(manifest|audit|preflight|acceptance|output)=(.+)$/.exec(arg);
      if (!match) throw Error('INVALID_ARGUMENT'); return [match[1], match[2]];
    });
    if (new Set(entries.map(([key]) => key)).size !== entries.length) throw Error('DUPLICATE_ARGUMENT');
    const args = Object.fromEntries(entries);
    if (entries.length !== 5) throw Error('MANIFEST_AUDIT_PREFLIGHT_ACCEPTANCE_OUTPUT_REQUIRED');
    const release = await verifyRelease(args.manifest, { projectRoot: fileURLToPath(new URL('../', import.meta.url)) });
    const [audit, preflight, acceptance] = await Promise.all(['audit', 'preflight', 'acceptance'].map(async key => JSON.parse(await readFile(args[key], 'utf8'))));
    for (const check of acceptance.checks ?? []) {
      if (!check.evidenceFile || await hashFile(check.evidenceFile) !== check.evidenceSha256) throw Error('ACCEPTANCE_EVIDENCE_CHECKSUM_FAILED');
      if (accountAcceptance.includes(check.name)) check.accountEvidence = JSON.parse(await readFile(check.evidenceFile, 'utf8'));
      if (fissionAcceptance.includes(check.name)) check.fissionEvidence = JSON.parse(await readFile(check.evidenceFile, 'utf8'));
    }
    const report = evaluateReleaseGate({ release, audit, preflight, acceptance });
    await writeFile(args.output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify(report, null, 2)); process.exitCode = report.status === 'passed' ? 0 : 2;
  } catch { console.error('RELEASE_GATE_FAILED: verify artifact and local evidence; no deployment performed.'); process.exitCode = 1; }
}
