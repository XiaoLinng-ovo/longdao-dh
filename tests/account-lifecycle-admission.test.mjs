import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountAcceptance, accountAdmissionBlockers, requiresAccountAdmission } from '../scripts/account-lifecycle-admission.mjs';
import { verifyReleaseAdmission } from '../scripts/production-release-gate.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const release={digest:'a'.repeat(64),migrations:[{name:'0102_account_closure_recovery.sql'}]};
function acceptance() {
  const proofs=[
    {status:'passed',oldSessionDenied:true,oldLoginDenied:true,repeatableReplay:true,sharedAssetAndBillingPreserved:true,allRestoredTasksQuarantined:true,mailSent:0,paidGenerationSubmitted:0},
    {status:'configuration-check-passed',blockers:[],productionRuntimeVerified:true,recovery:{status:'recovery-check-passed'},independentLedgerBackupVerified:true},
    {status:'passed',externalChannelVerified:true,cleanupFailureVerified:true,uncertainNotificationVerified:true,ledgerUnavailableVerified:true},
    {status:'passed',workersPausedDuringMigration:true,oldWorkersAbsent:true,sameSchemaRollbackPassed:true,smokePassed:true},
  ];
  return {checks:accountAcceptance.map((name,index)=>({name,status:'passed',evidenceSha256:'b'.repeat(64),accountEvidence:{...proofs[index],releaseDigest:release.digest}}))};
}
test('account migrations add recovery/readiness/alert/rollout requirements without changing legacy releases',()=>{
  assert.equal(requiresAccountAdmission(release),true);assert.equal(requiresAccountAdmission({migrations:[]}),false);
  assert.equal(accountAdmissionBlockers(release,{checks:[]}).length,4);
  assert.deepEqual(accountAdmissionBlockers({migrations:[]},{checks:[]}),[]);
  assert.deepEqual(accountAdmissionBlockers(release,acceptance()),[]);
});
test('a passed label alone, wrong digest, duplicate proof or unverified real channel never authorizes release',()=>{
  const evidence=acceptance();evidence.checks[2].accountEvidence.externalChannelVerified=false;
  assert.deepEqual(accountAdmissionBlockers(release,evidence),['ACCOUNT_ACCEPTANCE_REQUIRED:account-alert-delivery']);
  evidence.checks[0].accountEvidence.releaseDigest='c'.repeat(64);evidence.checks.push(evidence.checks[1]);
  assert.equal(accountAdmissionBlockers(release,evidence).length,3);
  delete evidence.checks[3].accountEvidence;assert.equal(accountAdmissionBlockers(release,evidence).length,4);
});
test('production admission rejects a legacy passed gate for an account recovery release',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'account-admission-fixture-')),file=join(directory,'gate.json');
  try {
    const candidate={...release,id:'account-candidate'};
    await writeFile(file,JSON.stringify({status:'passed',release:candidate.id,releaseDigest:candidate.digest,checkedAt:new Date().toISOString(),blockers:[]}));
    await assert.rejects(verifyReleaseAdmission(candidate,file),/ACCOUNT_LIFECYCLE_ADMISSION_REQUIRED/);
  } finally { await rm(directory,{recursive:true,force:true}); }
});
