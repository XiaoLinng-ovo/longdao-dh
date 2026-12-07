import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
import { registerCreativeRecoveryRoutes } from '../apps/server/src/modules/creative-request-recovery.ts';

test('creative recovery requires scoped, explicit consent and preserves bounded history', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async () => {
  const dispose=await billingTestDatabase(),app=Fastify();
  app.setErrorHandler((error,request,reply)=>reply.code(error instanceof HttpError?error.statusCode:error.statusCode??500).send({code:error instanceof HttpError?error.code:error.code}));
  await registerCreativeRecoveryRoutes(app);
  try {
    const org=randomUUID(),workspace=randomUUID(),owner=randomUUID(),peer=randomUUID(),task=randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Recovery fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Recovery fixture')",[workspace,org]);
    for(const id of [owner,peer]) {
      await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[id,id+'@test.invalid']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[id,workspace]);
    }
    const token=(await createSession(owner,workspace)).token,peerToken=(await createSession(peer,workspace)).token;
    await query(`INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key,parameters)
      VALUES($1,$2,$3,'storyboard','failed',$1::uuid::text,'{"creativePolicyVersion":1}'::jsonb)`,[task,workspace,owner]);
    const receipt=async()=>{
      const id=randomUUID();
      await query(`INSERT INTO generation_creative_requests(id,workspace_id,task_id,variant_index,stage,binding,request_hash,status,owner_token,error_code)
        VALUES($1,$2,$3,1,'concept','binding',md5($1::uuid::text)||md5($1::uuid::text),'unknown-execution',$4,'AI_PROVIDER_TIMEOUT')`,[id,workspace,task,randomUUID()]);
      return id;
    };
    const call=async(suffix:string,payload:unknown={},auth=token)=>app.inject({method:'POST',url:`/api/v1/generation-tasks/${task}/${suffix}`,headers:auth?{authorization:'Bearer '+auth}:{},payload});
    const first=await receipt();
    assert.equal((await call('creative-recovery-plan',{},'')).statusCode,401);
    assert.equal((await call('creative-recovery-plan',{},peerToken)).statusCode,409);
    const plan=await call('creative-recovery-plan');assert.equal(plan.statusCode,200);assert.deepEqual(plan.json().data.requestIds,[first]);
    const consent={requestIds:[first],confirmPossibleCharge:true};
    assert.equal((await call('creative-recovery',{requestIds:[first]})).statusCode,400);
    assert.equal((await call('creative-recovery',{...consent,confirmPossibleCharge:false})).statusCode,400);
    assert.equal((await call('creative-recovery',consent,peerToken)).statusCode,404);
    assert.equal((await call('creative-recovery',{...consent,requestIds:[randomUUID()]})).statusCode,409);
    assert.equal((await call('creative-recovery',consent)).statusCode,200);
    assert.equal((await call('creative-recovery',consent)).statusCode,200,'lost acknowledgement can be retried');
    const second=await receipt();
    assert.equal((await call('creative-recovery',consent)).statusCode,409,'stale consent never authorizes a later request');
    assert.equal((await call('creative-recovery',{...consent,requestIds:[second]})).statusCode,200);
    const third=await receipt();
    const limited=await call('creative-recovery',{...consent,requestIds:[third]});
    assert.equal(limited.statusCode,409);assert.equal(limited.json().code,'CREATIVE_RECOVERY_LIMIT_REACHED');
    assert.equal((await query('SELECT count(*)::int n FROM generation_creative_requests WHERE task_id=$1 AND status=\'unknown-execution\'',[task]))!.rows[0].n,3);
    assert.equal((await query('SELECT count(*)::int n FROM generation_creative_recoveries'))!.rows[0].n,2);
  } finally { await app.close();await dispose(); }
});
