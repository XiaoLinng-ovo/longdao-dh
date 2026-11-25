import type {FastifyInstance} from 'fastify';
import {withTransaction} from '../infrastructure/postgres.js';
import {platformUser,HttpError,idParams,uuidSchema,audit} from '../infrastructure/http.js';
import {requirePlatformBillingOperator} from './billing/service.js';
import {insertOutboxEvent} from '../infrastructure/outbox/index.js';
import {appealSafeText} from './generation-appeals.js';
import {ok} from '../types.js';
const label={type:'string',minLength:1,maxLength:200};
const amount={type:'string',pattern:'^(0|[1-9][0-9]{0,12})(\\.[0-9]{1,6})?$'};
export async function registerAppealFinanceRoutes(app:FastifyInstance){
  app.post<{Params:{id:string};Body:{usageId?:string;attemptKey:string;computeAccount:string;providerJobId:string;ledgerId:string;amount:string;unit:string;status:string;evidenceReference:string;requestKey:string;version:number}}>('/api/v1/platform/generation-appeals/:id/usage',{schema:{params:idParams,body:{type:'object',additionalProperties:false,required:['attemptKey','computeAccount','providerJobId','ledgerId','amount','unit','status','evidenceReference','requestKey','version'],properties:{usageId:uuidSchema,attemptKey:label,computeAccount:label,providerJobId:label,ledgerId:label,amount,unit:label,status:{enum:['pending','not-charged','charged']},evidenceReference:label,requestKey:uuidSchema,version:{type:'integer',minimum:1}}}}},async request=>{
    const user=await platformUser(request);await requirePlatformBillingOperator(user.id);const b=request.body;
    return ok(request,await withTransaction(async client=>{
      const appeal=(await client.query('SELECT * FROM generation_appeals WHERE id=$1 FOR UPDATE',[request.params.id])).rows[0];if(!appeal)throw new HttpError(404,'APPEAL_NOT_FOUND');
      const event=(await client.query('SELECT id FROM appeal_events WHERE appeal_id=$1 AND actor_id=$2 AND request_key=$3',[appeal.id,user.id,b.requestKey])).rows[0];if(event)return {saved:true};
      if(appeal.version!==b.version)throw new HttpError(409,'APPEAL_STALE','工单已更新，请刷新');
      if(['resolved','rejected','withdrawn'].includes(appeal.status))throw new HttpError(409,'APPEAL_CLOSED');
      if(appeal.status==='awaiting-confirmation')throw new HttpError(409,'APPEAL_DECISION_PENDING','请先转回处理中，再变更费用记录');
      if(b.status==='not-charged'&&Number(b.amount)!==0)throw new HttpError(400,'USAGE_AMOUNT_INVALID','未扣费记录的金额必须为零');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['compute-ledger:'+b.computeAccount+':'+b.ledgerId]);
      const existing=(await client.query('SELECT id,appeal_id,status FROM compute_usage_records WHERE compute_account=$1 AND ledger_id=$2',[b.computeAccount,b.ledgerId])).rows[0];
      if(existing&&(existing.id!==b.usageId||existing.appeal_id!==appeal.id||existing.status!=='pending'))throw new HttpError(409,'COMPUTE_LEDGER_ALREADY_RECORDED','该算力流水已登记，已确认记录不能重复入账或覆盖');
      if(b.usageId&&!existing)throw new HttpError(409,'COMPUTE_LEDGER_MISMATCH','原流水标识不匹配');
      if(existing)await client.query('UPDATE compute_usage_records SET status=$2,amount=$3::numeric,unit=$4,evidence_reference=$5,recorded_by=$6,verified_at=now() WHERE id=$1',[existing.id,b.status,b.amount,b.unit,appealSafeText(b.evidenceReference,200),user.id]);
      if(!existing)await client.query('INSERT INTO compute_usage_records(appeal_id,task_id,attempt_key,compute_account,provider_job_id,ledger_id,amount,unit,status,evidence_reference,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7::numeric,$8,$9,$10,$11)',[appeal.id,appeal.task_id,b.attemptKey,b.computeAccount,b.providerJobId,b.ledgerId,b.amount,b.unit,b.status,appealSafeText(b.evidenceReference,200),user.id]);
      const e=(await client.query("INSERT INTO appeal_events(appeal_id,actor_id,action,message,request_key) VALUES($1,$2,'billing',$3,$4) RETURNING id",[appeal.id,user.id,'算力费用已登记人工核对证据，金额 '+b.amount+' '+appealSafeText(b.unit,40)+'；本操作不执行扣款或退款',b.requestKey])).rows[0];
      await insertOutboxEvent(client,{workspaceId:appeal.workspace_id,topic:'appeal-notifications',eventType:'appeal.updated',idempotencyKey:e.id,payload:{eventId:e.id}});
      await client.query('UPDATE generation_appeals SET version=version+1,updated_at=now() WHERE id=$1',[appeal.id]);
      await audit(client,appeal.workspace_id,user.id,'appeal.usage.recorded','generation_appeal',appeal.id,request.requestId);return {saved:true,mode:'manual'};
    }));
  });
  app.post<{Params:{id:string};Body:{usageId:string;requestKey:string;amount:string;status:string;externalReference?:string;note:string;version:number}}>('/api/v1/platform/generation-appeals/:id/adjustments',{schema:{params:idParams,body:{type:'object',additionalProperties:false,required:['usageId','requestKey','amount','status','note','version'],properties:{usageId:uuidSchema,requestKey:uuidSchema,amount,status:{enum:['pending','completed','failed']},externalReference:label,note:{type:'string',minLength:5,maxLength:1000},version:{type:'integer',minimum:1}}}}},async request=>{
    const user=await platformUser(request);await requirePlatformBillingOperator(user.id);const b=request.body;
    return ok(request,await withTransaction(async client=>{
      const appeal=(await client.query('SELECT * FROM generation_appeals WHERE id=$1 FOR UPDATE',[request.params.id])).rows[0];if(!appeal)throw new HttpError(404,'APPEAL_NOT_FOUND');
      const existing=(await client.query('SELECT * FROM appeal_adjustments WHERE request_key=$1 FOR UPDATE',[b.requestKey])).rows[0];
      if(existing&&(existing.appeal_id!==appeal.id||existing.usage_id!==b.usageId||!(await client.query('SELECT $1::numeric=$2::numeric AS same',[existing.amount,b.amount])).rows[0].same))throw new HttpError(409,'ADJUSTMENT_KEY_CONFLICT');
      if(existing?.status===b.status)return {saved:true,id:existing.id};
      if(existing&&existing.status!=='pending')throw new HttpError(409,'ADJUSTMENT_FINAL');
      if(appeal.version!==b.version)throw new HttpError(409,'APPEAL_STALE','工单已更新，请刷新');
      if(['resolved','rejected','withdrawn'].includes(appeal.status))throw new HttpError(409,'APPEAL_CLOSED');
      if(appeal.status==='awaiting-confirmation')throw new HttpError(409,'APPEAL_DECISION_PENDING','请先转回处理中，再变更费用记录');
      const usage=(await client.query('SELECT * FROM compute_usage_records WHERE id=$1 AND appeal_id=$2 FOR UPDATE',[b.usageId,appeal.id])).rows[0];
      if(!usage||usage.status!=='charged')throw new HttpError(409,'CONFIRMED_CHARGE_REQUIRED','需先登记经核实的算力扣费');
      if(b.externalReference)b.externalReference=b.externalReference.trim();
      if(b.status==='completed'&&!b.externalReference)throw new HttpError(400,'REFUND_RECEIPT_REQUIRED','必须填写算力平台退款成功回执，不能把申请中标为已退款');
      if(b.status==='completed'){
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['refund-receipt:'+b.externalReference]);
        if((await client.query("SELECT 1 FROM appeal_adjustments WHERE external_reference=$1 AND status='completed' AND request_key<>$2",[b.externalReference,b.requestKey])).rowCount)throw new HttpError(409,'REFUND_RECEIPT_ALREADY_USED','该退款回执已关联其他处理记录');
      }
      const fits=(await client.query("SELECT $1::numeric>0 AND (COALESCE((SELECT sum(amount) FROM appeal_adjustments WHERE usage_id=$2 AND status IN ('pending','completed') AND request_key<>$3),0)+$1::numeric <= $4::numeric) AS fits",[b.amount,b.usageId,b.requestKey,usage.amount])).rows[0].fits;
      if(!fits&&b.status!=='failed')throw new HttpError(409,'REFUND_EXCEEDS_CHARGE','退款及待处理金额不得超过原消费');
      if(Number(b.amount)<=0)throw new HttpError(400,'REFUND_AMOUNT_INVALID');
      const row=existing?(await client.query('UPDATE appeal_adjustments SET status=$2,external_reference=$3,note=$4,updated_by=$5,updated_at=now() WHERE id=$1 RETURNING id',[existing.id,b.status,b.externalReference??null,appealSafeText(b.note,1000),user.id])).rows[0]:(await client.query('INSERT INTO appeal_adjustments(appeal_id,usage_id,request_key,amount,status,external_reference,note,recorded_by,updated_by) VALUES($1,$2,$3,$4::numeric,$5,$6,$7,$8,$8) RETURNING id',[appeal.id,b.usageId,b.requestKey,b.amount,b.status,b.externalReference??null,appealSafeText(b.note,1000),user.id])).rows[0];
      const message=b.status==='completed'?'人工核对已确认退款成功，金额 '+b.amount+' '+appealSafeText(usage.unit,40):b.status==='pending'?'退款处理中，尚未确认到账':'费用处理异常，等待核实';
      const e=(await client.query("INSERT INTO appeal_events(appeal_id,actor_id,action,message,request_key) VALUES($1,$2,'billing',$3,gen_random_uuid()) RETURNING id",[appeal.id,user.id,message])).rows[0];
      await insertOutboxEvent(client,{workspaceId:appeal.workspace_id,topic:'appeal-notifications',eventType:'appeal.updated',idempotencyKey:e.id,payload:{eventId:e.id}});
      await client.query('UPDATE generation_appeals SET version=version+1,updated_at=now() WHERE id=$1',[appeal.id]);
      await audit(client,appeal.workspace_id,user.id,'appeal.adjustment.'+b.status,'generation_appeal',appeal.id,request.requestId);return {saved:true,id:row.id,mode:'manual',executedTransfer:false};
    }));
  });
}

