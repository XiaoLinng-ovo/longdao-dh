import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {query,withTransaction} from '../apps/server/src/infrastructure/postgres.ts';
import {authorizeFissionSpendAccount,authorizeFissionTaskBudget,readFissionSpendBudget,linkFissionSpendRecovery,inheritFissionSpendRecovery} from '../apps/server/src/modules/fission-spend-commitments.ts';
import {authorizeFissionChatSpend,authorizeFissionVideoSpend} from '../apps/server/src/modules/fission-chat-spend-dispatch.ts';
import {authorizeFissionSpeechSpend} from '../apps/server/src/modules/fission-speech-spend-dispatch.ts';
import {authorizeFissionLookupSpend} from '../apps/server/src/modules/fission-lookup-spend-dispatch.ts';

test('suspended platform access cannot authorize money or inherit budgets through internal services',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),organization=randomUUID(),workspaceId=randomUUID(),actorId=randomUUID(),taskId=randomUUID(),target=randomUUID(),hash='a'.repeat(64),validUntil=new Date(Date.now()+3600000).toISOString();
  t.mock.method(globalThis,'fetch',async()=>{throw new Error('Administrator checks must never call providers');});
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Access fixture')",[organization]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[workspaceId,organization]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[actorId,actorId+'@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[actorId,workspaceId]);
    for(const id of [taskId,target])await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,input_snapshot,created_by) VALUES($1,$2,'product-video','queued',$3,'{}','{\"fixture\":true}',$4)",[id,workspaceId,randomUUID(),actorId]);
    const scope={workspaceId,taskId,actorId},accountInput={workspaceId,actorId,currency:'USD',limit:'10',validUntil,expectedRevision:0,evidenceSha256:hash,enabled:true};
    const account=await authorizeFissionSpendAccount(accountInput);
    const budgetInput={...scope,accountId:account.id,limit:'1',evidenceSha256:hash};await authorizeFissionTaskBudget(budgetInput);
    await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[taskId]);
    const common={...scope,maxRequestAmount:'0.1',costBasisSha256:hash,supplierAccountSha256:hash,validUntil};
    const source={sourceConfigId:randomUUID(),sourceRevision:1,bindingRevision:1,enterpriseRevision:1};
    const recovery={workspaceId,fromTaskId:taskId,toTaskId:target,actorId};
    const actions:[string,()=>Promise<unknown>,string][]=[
      ['enterprise allowance',()=>authorizeFissionSpendAccount({...accountInput,expectedRevision:1}),'FISSION_SPEND_ADMIN_REQUIRED'],
      ['task budget',()=>authorizeFissionTaskBudget(budgetInput),'FISSION_SPEND_ADMIN_REQUIRED'],
      ['budget read',()=>readFissionSpendBudget(scope),'FISSION_SPEND_ADMIN_REQUIRED'],
      ['explicit recovery link',()=>linkFissionSpendRecovery(recovery),'FISSION_SPEND_ADMIN_REQUIRED'],
      ['inherited recovery',()=>withTransaction(c=>inheritFissionSpendRecovery(c,recovery)),'FISSION_SPEND_RECOVERY_ACTOR_REQUIRED'],
      ['chat authorization',()=>authorizeFissionChatSpend({...common,...source,stage:'concept',capability:'storyboard'}),'FISSION_SPEND_ADMIN_REQUIRED'],
      ['video authorization',()=>authorizeFissionVideoSpend({...common,...source,videoMaxClipSeconds:5,videoQuoteNoChargeSha256:hash}),'FISSION_SPEND_ADMIN_REQUIRED'],
      ['ASR authorization',()=>authorizeFissionSpeechSpend({...common,stage:'reference-asr',requestModel:'fixture',sourceBindingSha256:hash,maxRequestUnits:2}),'FISSION_SPEND_ADMIN_REQUIRED'],
      ['OCR authorization',()=>authorizeFissionSpeechSpend({...common,stage:'reference-ocr',requestModel:'gateway-subtitle-ocr',sourceBindingSha256:hash,maxRequestUnits:2}),'FISSION_SPEND_ADMIN_REQUIRED'],
      ['TTS authorization',()=>authorizeFissionSpeechSpend({...common,stage:'speech',requestModel:'fixture',sourceBindingSha256:hash,maxRequestUnits:2}),'FISSION_SPEND_ADMIN_REQUIRED'],
      ['lookup authorization',()=>authorizeFissionLookupSpend({...common,sourceBindingSha256:hash,maxInputBytes:4096,maxKeywords:2}),'FISSION_SPEND_ADMIN_REQUIRED'],
    ];
    const snapshot=async()=>(await query("SELECT jsonb_build_object('accounts',(SELECT jsonb_agg(to_jsonb(a)) FROM fission_spend_accounts a),'budgets',(SELECT jsonb_agg(to_jsonb(b)) FROM fission_spend_budgets b),'links',(SELECT jsonb_agg(to_jsonb(l)) FROM fission_spend_task_links l),'audits',(SELECT jsonb_agg(to_jsonb(x)) FROM audit_logs x)) AS value"))!.rows[0].value;
    const before=await snapshot();
    for(const policy of [{status:'suspended',canUse:true},{status:'active',canUse:false}]){
      await query('INSERT INTO user_access_policies(user_id,status,can_use_platform) VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET status=excluded.status,can_use_platform=excluded.can_use_platform',[actorId,policy.status,policy.canUse]);
      for(const [name,operation,code]of actions)await t.test(policy.status+'/'+policy.canUse+' refuses '+name,async()=>{await assert.rejects(operation(),{code});assert.deepEqual(await snapshot(),before);});
    }
    await query("UPDATE user_access_policies SET status='active',can_use_platform=true WHERE user_id=$1",[actorId]);
    assert.ok(await readFissionSpendBudget(scope));
    assert.ok(await linkFissionSpendRecovery(recovery));
    assert.equal((await query('SELECT count(*)::int AS n FROM fission_spend_commitments'))!.rows[0].n,0);
  }finally{await dispose();}
});
