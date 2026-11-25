import type {FastifyInstance} from 'fastify';
import {query,withTransaction} from '../infrastructure/postgres.js';
import {workspaceUser,writerRoles,HttpError,idParams,uuidSchema,audit} from '../infrastructure/http.js';
import {ok} from '../types.js';

const disputed=new Set(['ORIGINAL_NATIVE_SCRIPT_MISMATCH','ORIGINAL_NATIVE_RECOGNITION_UNCERTAIN']);

export async function registerNativeSpeechReviewRoutes(app:FastifyInstance) {
  app.get<{Params:{id:string}}>('/api/v1/generation-tasks/:id/clips',{schema:{params:idParams}},async request=>{
    const user=await workspaceUser(request,writerRoles);
    const task=(await query('SELECT status FROM generation_tasks WHERE id=$1 AND workspace_id=$2',[request.params.id,user.workspaceId]))?.rows[0];
    if(!task)throw new HttpError(404,'TASK_NOT_FOUND');
    const rows=(await query(
      "SELECT s.variant_index,s.shot_index,a.id FROM fission_original_shots s JOIN assets a ON a.id=s.asset_id AND a.workspace_id=s.workspace_id WHERE s.task_id=$1 AND s.workspace_id=$2 AND a.status='ready' AND a.deleted_at IS NULL ORDER BY s.variant_index,s.shot_index",
      [request.params.id,user.workspaceId]))?.rows??[];
    return ok(request,{taskId:request.params.id,status:task.status,clips:rows.map(row=>({assetId:row.id,variant:row.variant_index,shot:row.shot_index,url:'/api/v1/assets/'+encodeURIComponent(row.id)+'/content'}))});
  });

  app.get<{Params:{id:string}}>('/api/v1/generation-tasks/:id/native-speech-review',{schema:{params:idParams}},async request=>{
    const user=await workspaceUser(request,writerRoles);
    const task=(await query('SELECT status,parameters FROM generation_tasks WHERE id=$1 AND workspace_id=$2',[request.params.id,user.workspaceId]))?.rows[0];
    if(!task)throw new HttpError(404,'TASK_NOT_FOUND');
    if(task.parameters?.renderMode!=='ai-original'||task.parameters?.audioMode!=='model-native')throw new HttpError(409,'NATIVE_REVIEW_NOT_APPLICABLE');
    const rows=(await query(
      "SELECT s.variant_index,s.shot_index,a.id,a.bucket,a.object_key,a.metadata FROM fission_original_shots s JOIN assets a ON a.id=s.asset_id AND a.workspace_id=s.workspace_id WHERE s.task_id=$1 AND s.workspace_id=$2 AND a.status='ready' AND a.deleted_at IS NULL ORDER BY s.variant_index,s.shot_index",
      [request.params.id,user.workspaceId]))?.rows??[];
    const shots=await Promise.all(rows.map(async row=>{
      const receipt=row.metadata?.nativeTranscriptReceipt;
      const approved=receipt?.key?(await query('SELECT id,reviewed_by,created_at,note FROM native_speech_reviews WHERE workspace_id=$1 AND asset_id=$2 AND receipt_key=$3 AND revoked_at IS NULL',[user.workspaceId,row.id,receipt.key]))?.rows[0]:undefined;
      return {assetId:row.id,variant:row.variant_index,shot:row.shot_index,url:'/api/v1/assets/'+encodeURIComponent(row.id)+'/content',receiptKey:receipt?.key??null,
        expected:receipt?.expectedText??'',actual:receipt?.transcript?.text??'',verdict:receipt?.verdict??'not-checked',
        canApprove:task.status==='failed'&&disputed.has(receipt?.verdict)&&typeof receipt?.expectedText==='string',
        approval:approved?{id:approved.id,reviewedBy:approved.reviewed_by,createdAt:approved.created_at,note:approved.note}:null};
    }));
    return ok(request,{taskId:request.params.id,status:task.status,shots});
  });

  app.post<{Params:{id:string};Body:{assetId:string;receiptKey:string|null;action:'approve'|'recheck';listened?:boolean;note?:string}}>(
    '/api/v1/generation-tasks/:id/native-speech-review',{schema:{params:idParams,body:{type:'object',additionalProperties:false,required:['assetId','receiptKey','action'],properties:{
      assetId:uuidSchema,receiptKey:{anyOf:[{type:'string',pattern:'^[a-f0-9]{64}$'},{type:'null'}]},action:{enum:['approve','recheck']},listened:{type:'boolean'},note:{type:'string',minLength:2,maxLength:500}
    }}}},async request=>{
      const user=await workspaceUser(request,writerRoles),body=request.body;
      return ok(request,await withTransaction(async client=>{
        const task=(await client.query('SELECT status,parameters FROM generation_tasks WHERE id=$1 AND workspace_id=$2 FOR UPDATE',[request.params.id,user.workspaceId])).rows[0];
        if(!task)throw new HttpError(404,'TASK_NOT_FOUND');
        if(task.status!=='failed')throw new HttpError(409,'NATIVE_REVIEW_TASK_NOT_FAILED','任务状态已变化，请刷新后操作');
        if(task.parameters?.renderMode!=='ai-original'||task.parameters?.audioMode!=='model-native')throw new HttpError(409,'NATIVE_REVIEW_NOT_APPLICABLE');
        const asset=(await client.query(
          "SELECT a.metadata FROM assets a WHERE a.id=$1 AND a.workspace_id=$2 AND a.status='ready' AND a.deleted_at IS NULL AND EXISTS(SELECT 1 FROM fission_original_shots s WHERE s.asset_id=a.id AND s.workspace_id=a.workspace_id AND s.task_id=$3) FOR UPDATE",
          [body.assetId,user.workspaceId,request.params.id])).rows[0];
        if(!asset)throw new HttpError(404,'NATIVE_REVIEW_SHOT_NOT_FOUND');
        const receipt=asset.metadata?.nativeTranscriptReceipt;
        if((receipt?.key??null)!==body.receiptKey)throw new HttpError(409,'NATIVE_REVIEW_STALE','识别结果已变化，请刷新后重新核听');
        if(body.action==='approve') {
          if(!body.listened||!body.note?.trim()||body.note.trim().length<2)throw new HttpError(400,'NATIVE_REVIEW_CONFIRMATION_REQUIRED','请确认已核听，并填写核听结论');
          if(!receipt?.key||typeof receipt.expectedText!=='string'||!disputed.has(receipt.verdict))throw new HttpError(409,'NATIVE_REVIEW_EVIDENCE_REQUIRED','当前镜头没有可复核的争议识别结果');
          await client.query('INSERT INTO native_speech_reviews(workspace_id,asset_id,task_id,receipt_key,reviewed_by,note) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace_id,asset_id,receipt_key) WHERE revoked_at IS NULL DO NOTHING',
            [user.workspaceId,body.assetId,request.params.id,receipt.key,user.id,body.note.trim()]);
        }else{
          // Rechecking only invalidates recognition, never the paid video checkpoint.
          await client.query('UPDATE native_speech_reviews SET revoked_at=now() WHERE workspace_id=$1 AND asset_id=$2 AND revoked_at IS NULL',[user.workspaceId,body.assetId]);
          await client.query("UPDATE assets SET metadata=metadata-'nativeTranscriptReceipt' WHERE id=$1 AND workspace_id=$2",[body.assetId,user.workspaceId]);
        }
        await audit(client,user.workspaceId,user.id,'generation.native-speech.'+body.action,'generation_task',request.params.id,request.requestId);
        return {saved:true,action:body.action};
      }));
    });
}
