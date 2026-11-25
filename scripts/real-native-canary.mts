import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createSession} from '../apps/server/src/infrastructure/session.js';
import {query,closeDatabase} from '../apps/server/src/infrastructure/postgres.js';

const taskId='dd120ecd-56f9-44e1-970c-9b871a55376c';
const origin='http://127.0.0.1:4182';
const output=resolve('.local/reports/real-native-20261123');await mkdir(output,{recursive:true});
const task=(await query('SELECT id,created_by,workspace_id,status FROM generation_tasks WHERE id=$1',[taskId]))!.rows[0];assert.ok(task);
const link=(await query('SELECT batch_id,item_id FROM fission_batch_tasks WHERE task_id=$1',[taskId]))!.rows[0];assert.ok(link);
const session=await createSession(task.created_by,task.workspace_id);
const call=async(path:string,body?:unknown)=>{const response=await fetch(origin+'/api/v1'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+session.token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(120000)});const value=await response.json();if(!response.ok)throw Error(JSON.stringify({status:response.status,code:value.error?.code,message:value.error?.message}));return value.data;};
try{
  if(process.argv.includes('--plan')){
    assert.equal(task.status,'failed');
    const plan=await call('/fission-batches/'+link.batch_id+'/plan',{stage:'retry',itemIds:[link.item_id],requestKey:'real-test-20261123-'+randomUUID()});
    await writeFile(join(output,'plan.json'),JSON.stringify(plan,null,2));
    console.log(JSON.stringify({operationId:plan.operationId,total:plan.total,specs:plan.specs?.map((s:any)=>({stage:s.stage,retryTaskId:s.retryTaskId,reuseReservation:s.reuseReservation,type:s.body?.type})),excluded:plan.excluded}));
    if(process.argv.includes('--commit')){
      assert.equal(plan.specs.length,1);assert.equal(plan.specs[0].retryTaskId,taskId);assert.equal(plan.specs[0].stage,'generate');
      const result=await call('/fission-batches/'+link.batch_id+'/commit',{operationId:plan.operationId});
      await writeFile(join(output,'commit.json'),JSON.stringify({checkedAt:new Date().toISOString(),taskId,batchId:link.batch_id,operationId:plan.operationId,saved:true},null,2));
      console.log('COMMITTED '+taskId);
    }
  }
  if(process.argv.includes('--monitor')){
    const deadline=Date.now()+45*60*1000;let last='';
    while(Date.now()<deadline){
      const current=await call('/generation-tasks/'+taskId);
      const shots=(await query('SELECT shot_index,asset_id,provider_job_id,updated_at FROM fission_original_shots WHERE task_id=$1 ORDER BY variant_index,shot_index',[taskId]))!.rows;
      const record={checkedAt:new Date().toISOString(),taskId,status:current.status,progress:current.progress,errorCode:current.errorCode,errorMessage:current.errorMessage,progressInfo:current.progressInfo,outputAssetId:current.outputAssetId,shots};
      await writeFile(join(output,'latest.json'),JSON.stringify(record,null,2));
      const signature=JSON.stringify({...record,checkedAt:undefined});if(signature!==last){console.log(JSON.stringify(record));last=signature;}
      if(['failed','succeeded','cancelled'].includes(current.status)){
        await writeFile(join(output,'terminal.json'),JSON.stringify(current,null,2));
        if(current.status==='failed'){const review=await call('/generation-tasks/'+taskId+'/native-speech-review').catch(e=>({unavailable:String(e)}));await writeFile(join(output,'review.json'),JSON.stringify(review,null,2));}
        break;
      }
      await new Promise(done=>setTimeout(done,10000));
    }
  }
}finally{await query('UPDATE sessions SET revoked_at=now() WHERE token_hash=encode(sha256($1::bytea),\'hex\')',[Buffer.from(session.token)]).catch(()=>undefined);await closeDatabase();}
