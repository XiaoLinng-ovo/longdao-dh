import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {buildApp} from '../apps/server/src/app.ts';
import {query,withTransaction} from '../apps/server/src/infrastructure/postgres.ts';
import {createSession} from '../apps/server/src/infrastructure/session.ts';
import {billingTestDatabase} from './billing-test-database.mts';
import {loadProductFactPack,assertTaskProductFactsCurrent} from '../apps/server/src/modules/product-fact-records.ts';

test('authorized fact source API is scoped, idempotent, atomic and cannot overwrite manual corrections',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  const fetch=globalThis.fetch;globalThis.fetch=async()=>{throw new Error('Network forbidden during source ingestion');};
  try{
    const admin=randomUUID(),operator=randomUUID(),product=randomUUID(),source=randomUUID();
    const scopes=[0,1].map(()=>({org:randomUUID(),workspace:randomUUID()}));
    for(const user of [admin,operator])await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Source fixture')",[user,user+'@fixture.invalid']);
    for(const scope of scopes){
      await query("INSERT INTO organizations(id,name) VALUES($1,'Source fixture')",[scope.org]);
      await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Source fixture')",[scope.workspace,scope.org]);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin'),($3,$2,'brand_operator')",[admin,scope.workspace,operator]);
      await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()+interval '1 month')",[scope.org,admin]);
    }
    const workspace=scopes[0].workspace;
    await query("INSERT INTO products(id,workspace_id,title) VALUES($1,$2,'Authorized fixture cup')",[product,workspace]);
    const token=(await createSession(admin,workspace)).token,operatorToken=(await createSession(operator,workspace)).token,otherToken=(await createSession(admin,scopes[1].workspace)).token;
    const path='/api/v1/products/'+product+'/fact-sources',endpoint=path+'/'+source;
    const call=async(method:'GET'|'PUT'|'POST',url:string,body?:unknown,as=token)=>app.inject({method,url,headers:{authorization:'Bearer '+as},...(body?{payload:body}:{})});
    const future=new Date(Date.now()+30*86400000).toISOString(),observed=new Date(Date.now()-1000).toISOString(),validFrom=new Date(Date.now()-86400000).toISOString();
    const grant={sourceKind:'catalog',sourceRef:'First-party approved catalog',allowedSkuKeys:['cup-500'],allowedAttributes:['capacity','price'],expiresAt:future,status:'active',expectedRevision:0};
    const fact={factKey:'capacity',skuKey:'cup-500',attribute:'capacity',value:'500',unit:'ml',factText:'容量500ml',validFrom,validUntil:null,dynamic:false};
    const batch={requestKey:randomUUID(),expectedSourceRevision:1,expectedSequence:0,documentRef:'catalog/7',declaredDocumentSha256:'a'.repeat(64),observedAt:observed,facts:[fact],revokeKeys:[] as string[]};
    await t.test('only administrators can grant a scoped source and another enterprise cannot access it',async()=>{
      assert.equal((await call('PUT',endpoint,grant,operatorToken)).statusCode,403);
      assert.equal((await call('PUT',endpoint,grant,otherToken)).statusCode,404);
      const created=await call('PUT',endpoint,grant);assert.equal(created.statusCode,200,created.body);
      assert.equal(created.json().data.source.revision,1);
      assert.equal((await call('GET',path,undefined,otherToken)).statusCode,404);
      assert.equal((await call('POST',endpoint+'/ingestions',batch,operatorToken)).statusCode,403);
      assert.equal((await call('POST',endpoint+'/ingestions',batch,otherToken)).statusCode,404);
    });
    let factId='';const task=randomUUID();
    await t.test('concurrent replay writes once and preserves independent payload and declared-document hashes',async()=>{
      const results=await Promise.all([call('POST',endpoint+'/ingestions',batch),call('POST',endpoint+'/ingestions',batch)]);
      for(const response of results)assert.equal(response.statusCode,200,response.body);
      assert.deepEqual(results.map(response=>response.json().data.reused).sort(),[false,true]);
      factId=results[0].json().data.imported[0].id;
      const receipt=(await query('SELECT * FROM product_fact_source_ingestions WHERE source_id=$1',[source]))!.rows;
      assert.equal(receipt.length,1);assert.equal(receipt[0].declared_document_sha256,'a'.repeat(64));assert.notEqual(receipt[0].payload_sha256,receipt[0].declared_document_sha256);
      assert.equal(receipt[0].authorization_snapshot.allowedSkuKeys[0],'cup-500');assert.equal(receipt[0].payload.facts[0].factText,fact.factText);
      assert.deepEqual(receipt[0].submitted_payload,batch,'the submitted expiry and source wording remain independent of normalized acceptance');
      const receiptPath=endpoint+'/ingestions/'+receipt[0].id;
      assert.equal((await call('GET',receiptPath)).json().data.ingestion.payload.facts[0].factText,fact.factText);
      assert.equal((await call('GET',receiptPath,undefined,otherToken)).statusCode,404);
      assert.equal((await call('GET',receiptPath,undefined,operatorToken)).statusCode,403);
      const record=(await query('SELECT * FROM product_fact_records WHERE id=$1',[factId]))!.rows[0];
      assert.equal(record.status,'verified');assert.equal(new Date(record.valid_until).toISOString(),future);assert.match(record.source_ref,/declared-sha256/);
      const brief={name:'Cup',appearance:'White cup',facts:[fact.factText],prohibitedClaims:'',imageAssetIds:[],revision:'fixture'};
      const pack=await loadProductFactPack(workspace,product,brief,'cup-500');
      assert.equal(pack.status,'available');assert.equal(pack.facts[0].status,'verified');
      await query("INSERT INTO generation_tasks(id,workspace_id,product_id,task_type,status,idempotency_key,created_by,parameters,input_snapshot) VALUES($1,$2,$3,'product-video','queued',$4,$5,$6::jsonb,$7::jsonb)",[task,workspace,product,randomUUID(),admin,JSON.stringify({productFactPackFingerprint:pack.fingerprint}),JSON.stringify({brief,productFactPack:pack})]);
      await withTransaction(client=>assertTaskProductFactsCurrent(client,workspace,task));
    });
    await t.test('changed replay, stale sequence, bad scope and partial invalid batches never mutate facts',async()=>{
      const variants=[{...batch,facts:[{...fact,value:'501'}]},{...batch,requestKey:randomUUID()},{...batch,requestKey:randomUUID(),expectedSequence:1,facts:[fact,{...fact,factKey:'forbidden',attribute:'medical'}]},{...batch,requestKey:randomUUID(),expectedSequence:1,facts:[{...fact,attribute:'price',value:'9.9',factText:'9.9',unit:''}]}];
      for(const body of variants){const response=await call('POST',endpoint+'/ingestions',body);assert.equal(response.statusCode,409,response.body);}
      assert.equal((await query('SELECT count(*)::int AS n FROM product_fact_records'))!.rows[0].n,1);
      assert.equal((await query('SELECT revision,value FROM product_fact_records WHERE id=$1',[factId]))!.rows[0].revision,1);
      assert.equal((await query('SELECT sequence FROM product_fact_source_grants WHERE id=$1',[source]))!.rows[0].sequence,1);
    });
    await t.test('a storage failure after the first inserted fact rolls back the entire batch and sequence',async()=>{
      await query("CREATE FUNCTION fixture_reject_source_value() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.value='999' THEN RAISE EXCEPTION 'Injected source record storage failure'; END IF; RETURN NEW; END $$");
      await query('CREATE TRIGGER fixture_source_write_failure BEFORE INSERT ON product_fact_records FOR EACH ROW EXECUTE FUNCTION fixture_reject_source_value()');
      try{
        const response=await call('POST',endpoint+'/ingestions',{...batch,requestKey:randomUUID(),expectedSequence:1,facts:[{...fact,factKey:'a-new'},{...fact,factKey:'b-fail',value:'999',factText:'容量999ml'}]});
        assert.equal(response.statusCode,500,response.body);
        assert.equal((await query('SELECT count(*)::int AS n FROM product_fact_records'))!.rows[0].n,1);
        assert.equal((await query('SELECT count(*)::int AS n FROM product_fact_source_items'))!.rows[0].n,1);
        assert.equal((await query('SELECT count(*)::int AS n FROM product_fact_source_ingestions'))!.rows[0].n,1);
        assert.equal((await query('SELECT sequence FROM product_fact_source_grants WHERE id=$1',[source]))!.rows[0].sequence,1);
      }finally{
        await query('DROP TRIGGER fixture_source_write_failure ON product_fact_records');
        await query('DROP FUNCTION fixture_reject_source_value()');
      }
    });
    await t.test('manual changes are preserved until an administrator explicitly revises the source authorization',async()=>{
      const body={skuKey:'cup-500',attribute:'capacity',value:'501',unit:'ml',factText:'容量501ml',sourceKind:'operator-confirmed',sourceRef:'Manual fixture correction',observedAt:observed,validFrom,validUntil:null,dynamic:false,status:'verified',expectedRevision:1};
      const manual=await call('PUT','/api/v1/products/'+product+'/fact-records/'+factId,body,operatorToken);assert.equal(manual.statusCode,200,manual.body);
      await assert.rejects(withTransaction(client=>assertTaskProductFactsCurrent(client,workspace,task)),error=>(error as any).code==='PRODUCT_FACT_CHANGED');
      const sync=await call('POST',endpoint+'/ingestions',{...batch,requestKey:randomUUID(),expectedSequence:1});
      assert.equal(sync.statusCode,409,sync.body);assert.equal(sync.json().error.code,'PRODUCT_SOURCE_MANUAL_CHANGE');
      assert.equal((await query('SELECT value FROM product_fact_records WHERE id=$1',[factId]))!.rows[0].value,'501');
      const revoke=await call('PUT',endpoint,{...grant,status:'revoked',expectedRevision:1});assert.equal(revoke.statusCode,200,revoke.body);
      assert.equal((await query('SELECT status FROM product_fact_records WHERE id=$1',[factId]))!.rows[0].status,'revoked');
      const pack=await loadProductFactPack(workspace,product,{name:'Cup',appearance:'White cup',facts:[body.factText],prohibitedClaims:'',imageAssetIds:[],revision:'fixture'},'cup-500');
      assert.equal(pack.status,'insufficient','revoked catalog evidence cannot authorize a new paid shot');
      assert.equal((await call('POST',endpoint+'/ingestions',batch)).statusCode,409);
      const renew=await call('PUT',endpoint,{...grant,expectedRevision:2});assert.equal(renew.statusCode,200,renew.body);
      const restored=await call('POST',endpoint+'/ingestions',{...batch,requestKey:randomUUID(),expectedSourceRevision:3,expectedSequence:1});assert.equal(restored.statusCode,200,restored.body);
      assert.equal(restored.json().data.imported[0].id,factId);
      const removed=await call('POST',endpoint+'/ingestions',{...batch,requestKey:randomUUID(),expectedSourceRevision:3,expectedSequence:2,facts:[],revokeKeys:['capacity']});assert.equal(removed.statusCode,200,removed.body);
      assert.deepEqual(removed.json().data.revoked,[factId]);
      assert.equal((await query('SELECT status FROM product_fact_records WHERE id=$1',[factId]))!.rows[0].status,'revoked');
    });
    await t.test('conflicting authorized sources remain separate and stop new paid-shot submission',async()=>{
      const restore=await call('POST',endpoint+'/ingestions',{...batch,requestKey:randomUUID(),expectedSourceRevision:3,expectedSequence:3});assert.equal(restore.statusCode,200,restore.body);
      const alternate=path+'/'+randomUUID();
      const authorization=await call('PUT',alternate,{...grant,sourceRef:'Second authorized catalog'});assert.equal(authorization.statusCode,200,authorization.body);
      const imported=await call('POST',alternate+'/ingestions',{...batch,requestKey:randomUUID(),facts:[{...fact,value:'600',factText:'容量600ml'}]});assert.equal(imported.statusCode,200,imported.body);
      const pack=await loadProductFactPack(workspace,product,{name:'Cup',appearance:'White cup',facts:[fact.factText],prohibitedClaims:'',imageAssetIds:[],revision:'fixture'},'cup-500');
      assert.equal(pack.status,'conflict');assert.deepEqual(pack.conflictingAttributes,['capacity']);
      await assert.rejects(withTransaction(client=>assertTaskProductFactsCurrent(client,workspace,task)),error=>(error as any).code==='PRODUCT_FACT_CONFLICT');
      assert.equal((await query('SELECT value FROM product_fact_records WHERE id=$1',[factId]))!.rows[0].value,'500','second source cannot overwrite first-source evidence');
    });
    await t.test('database foreign keys reject cross-enterprise source mappings',async()=>{
      await assert.rejects(query('INSERT INTO product_fact_source_items(workspace_id,product_id,source_id,fact_key,fact_id,fact_revision) VALUES($1,$2,$3,$4,$5,1)',[scopes[1].workspace,product,source,'foreign',randomUUID()]),error=>(error as any).code==='23503');
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
    });
  }finally{globalThis.fetch=fetch;await app.close();await dispose();}
});
