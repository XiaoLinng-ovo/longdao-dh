import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { query,withTransaction } from '../infrastructure/postgres.js';
import { audit,HttpError,tenantAdmin,idParams,uuidSchema } from '../infrastructure/http.js';
import { ENTERPRISE_AI_ORIGIN,enterpriseCapabilities,readEnterpriseAi,enterpriseConfigColumns,checkEnterpriseModel,type EnterpriseConfigRow,type EnterpriseCapability } from '../infrastructure/ai-providers/enterprise-config.js';
import { encryptSecret,decryptSecret } from './settings/secrets.js';
import { probeOpenAiModels } from './ai-models.js';
import { ok } from '../types.js';
const body=(properties:Record<string,unknown>,required:string[]=[])=>({type:'object',additionalProperties:false,properties,required});
const revision={type:'integer',minimum:0},apiKey={type:'string',minLength:8,maxLength:4096};
async function validationResponse(response:Response) {
 const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let size=0;
 try{while(reader){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.length;if(size>65536)throw new Error('Response too large');chunks.push(chunk.value);}}finally{await reader?.cancel().catch(()=>undefined);}
 return Buffer.concat(chunks).toString('utf8');
}
const editProperties={name:{type:'string',minLength:1,maxLength:80,pattern:'.*\\S.*'},model:{type:'string',minLength:1,maxLength:200,pattern:'^\\S+$'},apiKey,enabled:{type:'boolean'},expectedRevision:revision,confirmAffected:{type:'boolean'}};
function keyValue(key:string) {const value=key.trim();if(value.length<8||/\s/.test(value))throw new HttpError(400,'AI_KEY_INVALID','API Key 不能包含空白字符且长度至少为 8');return value;}
async function scope(workspaceId:string,client?:PoolClient) {const row=await readEnterpriseAi(workspaceId,client);if(!row||row.organizationStatus!=='active')throw new HttpError(403,'ENTERPRISE_SUSPENDED');return row;}
async function lock(client:PoolClient,workspaceId:string) {await client.query('SELECT o.id FROM organizations o JOIN workspaces w ON w.organization_id=o.id WHERE w.id=$1 FOR UPDATE OF o',[workspaceId]);return scope(workspaceId,client);}
async function configRow(organizationId:string,id:string,client?:PoolClient) {
 const sql=`SELECT ${enterpriseConfigColumns} FROM enterprise_ai_configs WHERE organization_id=$1 AND id=$2 AND deleted_at IS NULL`;
 const row=(client?await client.query<EnterpriseConfigRow>(sql,[organizationId,id]):await query<EnterpriseConfigRow>(sql,[organizationId,id]))?.rows[0];
 if(!row)throw new HttpError(404,'AI_CONFIG_NOT_FOUND','配置不存在或不属于当前企业');return row;
}
export async function enterpriseAiView(workspaceId:string,management:boolean) {
 const settings=await scope(workspaceId);
 const configs=(await query<EnterpriseConfigRow>(`SELECT ${enterpriseConfigColumns} FROM enterprise_ai_configs WHERE organization_id=$1 AND deleted_at IS NULL ORDER BY created_at,id`,[settings.organizationId]))?.rows??[];
 const bindings=(await query<{capability:EnterpriseCapability;configId:string|null;revision:number}>('SELECT capability,config_id AS "configId",revision FROM enterprise_ai_bindings WHERE organization_id=$1',[settings.organizationId]))?.rows??[];
 const catalog=(await query<{model:string;capabilities:EnterpriseCapability[];enabled:boolean}>('SELECT model,capabilities,enabled FROM enterprise_model_catalog ORDER BY model'))?.rows??[];
 const purposes=enterpriseCapabilities.map(capability=>{
  const binding=bindings.find(b=>b.capability===capability),config=configs.find(c=>c.id===binding?.configId),known=catalog.find(m=>m.model===config?.model);
  const status=!binding?.configId?'unbound':!config?.enabled?'disabled':!config.secret||!config.model?'incomplete':known&&(!known.enabled||!known.capabilities.includes(capability))?'incompatible':config.validations[capability]?.status==='passed'?'validated':config.validations[capability]?.status==='failed'?'failed':'pending';
  return {capability,configId:binding?.configId??null,revision:binding?.revision??0,model:config?.model??'',configName:config?.name??'',status,ready:settings.enabled&&['validated','pending','failed'].includes(status)};
 });
 return {baseUrl:ENTERPRISE_AI_ORIGIN,enabled:settings.enabled,revision:settings.revision,capabilities:purposes,
 ...(management?{catalog,configs:configs.map(({secret,legacySourceId,...c})=>({...c,hasApiKey:Boolean(secret)}))}:{})};
}
export async function registerEnterpriseAiRoutes(app:FastifyInstance) {
 app.addHook('preValidation',async request=>{
  if(request.url.startsWith('/api/v1/enterprise/ai')&&request.body&&typeof request.body==='object'&&['baseUrl','apiUrl','endpoint'].some(key=>Object.hasOwn(request.body as object,key)))throw new HttpError(400,'ENTERPRISE_AI_ORIGIN_FIXED','企业 API 地址由平台固定，不能修改');
 });
 app.get('/api/v1/enterprise/ai',async request=>{const user=await tenantAdmin(request);return ok(request,await enterpriseAiView(user.workspaceId,true));});
 app.put<{Body:{enabled:boolean;expectedRevision:number;confirmAffected?:boolean}}>('/api/v1/enterprise/ai',{schema:{body:body({enabled:{type:'boolean'},expectedRevision:revision,confirmAffected:{type:'boolean'}},['enabled','expectedRevision'])}},async request=>{
  const user=await tenantAdmin(request);
  await withTransaction(async client=>{const s=await lock(client,user.workspaceId);if(s.revision!==request.body.expectedRevision)throw new HttpError(409,'AI_CONFIG_CHANGED','总开关已更新，请刷新后重试');
   if(s.enabled&&!request.body.enabled&&!request.body.confirmAffected)throw new HttpError(409,'AI_CHANGE_CONFIRMATION_REQUIRED','关闭后所有企业 AI 用途及原任务查询将停用，请确认');
   await client.query(`INSERT INTO enterprise_ai_settings(organization_id,enabled,updated_by) VALUES($1,$2,$3) ON CONFLICT(organization_id) DO UPDATE SET enabled=$2,revision=enterprise_ai_settings.revision+1,updated_by=$3,updated_at=now()`,[s.organizationId,request.body.enabled,user.id]);
   await audit(client,user.workspaceId,user.id,'enterprise.ai.switch','organization',s.organizationId,request.requestId);
  });return ok(request,await enterpriseAiView(user.workspaceId,true));
 });
 app.post<{Body:{name:string;model:string;apiKey:string;enabled:boolean}}>('/api/v1/enterprise/ai/configs',{schema:{body:body(editProperties,['name','model','apiKey','enabled'])}},async request=>{
  const user=await tenantAdmin(request),b=request.body,key=keyValue(b.apiKey);
  await withTransaction(async client=>{const s=await lock(client,user.workspaceId);
   if((await client.query('SELECT 1 FROM enterprise_ai_configs WHERE organization_id=$1 AND lower(name)=lower($2) AND deleted_at IS NULL',[s.organizationId,b.name.trim()])).rowCount)throw new HttpError(409,'AI_CONFIG_NAME_EXISTS','配置名称已存在');
   if((await client.query('SELECT count(*)::int AS n FROM enterprise_ai_configs WHERE organization_id=$1 AND deleted_at IS NULL',[s.organizationId])).rows[0].n>=100)throw new HttpError(409,'AI_CONFIG_LIMIT','每个企业最多保存 100 个配置');
   const c=(await client.query(`INSERT INTO enterprise_ai_configs(organization_id,name,model,secret,key_suffix,enabled,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[s.organizationId,b.name.trim(),b.model.trim(),JSON.stringify(encryptSecret(key)),key.slice(-4),b.enabled,user.id])).rows[0];
   await client.query('INSERT INTO enterprise_ai_config_versions(config_id,revision,model,secret) SELECT id,runtime_revision,model,secret FROM enterprise_ai_configs WHERE id=$1',[c.id]);
   await audit(client,user.workspaceId,user.id,'enterprise.ai.config.create','enterprise_ai_config',c.id,request.requestId);
  });return ok(request,await enterpriseAiView(user.workspaceId,true));
 });
 app.put<{Params:{id:string};Body:{name:string;model:string;apiKey?:string;enabled:boolean;expectedRevision:number;confirmAffected?:boolean}}>('/api/v1/enterprise/ai/configs/:id',{schema:{params:idParams,body:body(editProperties,['name','model','enabled','expectedRevision'])}},async request=>{
  const user=await tenantAdmin(request),b=request.body;
  await withTransaction(async client=>{const s=await lock(client,user.workspaceId),c=await configRow(s.organizationId,request.params.id,client);
   if(c.revision!==b.expectedRevision)throw new HttpError(409,'AI_CONFIG_CHANGED','此配置已更新，请重新打开后编辑');
   if((await client.query('SELECT 1 FROM enterprise_ai_configs WHERE organization_id=$1 AND lower(name)=lower($2) AND id<>$3 AND deleted_at IS NULL',[s.organizationId,b.name.trim(),c.id])).rowCount)throw new HttpError(409,'AI_CONFIG_NAME_EXISTS','配置名称已存在');
   const key=b.apiKey?keyValue(b.apiKey):null,changed=Boolean(key)||c.model!==b.model||c.enabled!==b.enabled;
   const used=(await client.query('SELECT capability FROM enterprise_ai_bindings WHERE organization_id=$1 AND config_id=$2 AND capability=ANY($3::text[])',[s.organizationId,c.id,enterpriseCapabilities])).rows;
   if(changed&&(used.length||!b.enabled)&&!b.confirmAffected)throw new HttpError(409,'AI_CHANGE_CONFIRMATION_REQUIRED','此修改将影响已分配用途或原任务，请确认');
   await client.query(`UPDATE enterprise_ai_configs SET name=$2,model=$3,secret=$4,key_suffix=$5,enabled=$6,revision=revision+1,runtime_revision=runtime_revision+$7,
    validations=CASE WHEN $7=1 THEN '{}'::jsonb ELSE validations END,last_detected_at=CASE WHEN $7=1 THEN NULL ELSE last_detected_at END,last_detection=CASE WHEN $7=1 THEN NULL ELSE last_detection END,
    legacy_source_id=CASE WHEN $7=1 THEN NULL ELSE legacy_source_id END,updated_by=$8,updated_at=now() WHERE id=$1`,
    [c.id,b.name.trim(),b.model,key?JSON.stringify(encryptSecret(key)):c.secret?JSON.stringify(c.secret):null,key?key.slice(-4):c.keySuffix,b.enabled,changed?1:0,user.id]);
   if(changed)await client.query('INSERT INTO enterprise_ai_config_versions(config_id,revision,model,secret,legacy_source_id) SELECT id,runtime_revision,model,secret,legacy_source_id FROM enterprise_ai_configs WHERE id=$1',[c.id]);
   await audit(client,user.workspaceId,user.id,'enterprise.ai.config.update','enterprise_ai_config',c.id,request.requestId);
  });return ok(request,await enterpriseAiView(user.workspaceId,true));
 });
 app.delete<{Params:{id:string};Body:{expectedRevision:number;confirmAffected:boolean}}>('/api/v1/enterprise/ai/configs/:id',{schema:{params:idParams,body:body({expectedRevision:revision,confirmAffected:{const:true}},['expectedRevision','confirmAffected'])}},async request=>{
  const user=await tenantAdmin(request);await withTransaction(async client=>{const s=await lock(client,user.workspaceId),c=await configRow(s.organizationId,request.params.id,client);
   if(c.revision!==request.body.expectedRevision)throw new HttpError(409,'AI_CONFIG_CHANGED','配置已更新，请刷新后重试');
   if((await client.query('SELECT 1 FROM enterprise_ai_bindings WHERE organization_id=$1 AND config_id=$2 AND capability=ANY($3::text[])',[s.organizationId,c.id,enterpriseCapabilities])).rowCount)throw new HttpError(409,'AI_CONFIG_IN_USE','配置仍被用途使用，请先替换或解绑');
   await client.query('UPDATE enterprise_ai_configs SET deleted_at=now(),enabled=false,revision=revision+1,updated_by=$2 WHERE id=$1',[c.id,user.id]);
   await audit(client,user.workspaceId,user.id,'enterprise.ai.config.delete','enterprise_ai_config',c.id,request.requestId);
  });return ok(request,await enterpriseAiView(user.workspaceId,true));
 });
 app.put<{Params:{capability:EnterpriseCapability};Body:{configId:string|null;expectedRevision:number;expectedConfigRevision?:number}}>('/api/v1/enterprise/ai/bindings/:capability',{schema:{params:body({capability:{enum:[...enterpriseCapabilities]}},['capability']),body:body({configId:{anyOf:[uuidSchema,{type:'null'}]},expectedRevision:revision,expectedConfigRevision:revision},['configId','expectedRevision'])}},async request=>{
  const user=await tenantAdmin(request),b=request.body,capability=request.params.capability;
  await withTransaction(async client=>{const s=await lock(client,user.workspaceId),previous=(await client.query('SELECT revision FROM enterprise_ai_bindings WHERE organization_id=$1 AND capability=$2',[s.organizationId,capability])).rows[0];
   if((previous?.revision??0)!==b.expectedRevision)throw new HttpError(409,'AI_BINDING_CHANGED','此用途已更新，请重新打开后修改');
   if(b.configId){const c=await configRow(s.organizationId,b.configId,client);if(c.revision!==b.expectedConfigRevision)throw new HttpError(409,'AI_CONFIG_CHANGED','所选配置已更新，请刷新后选择');
    if(!c.enabled||!c.secret||!c.model)throw new HttpError(409,'AI_CONFIG_INCOMPLETE','请选择已启用且密钥、模型完整的配置');await checkEnterpriseModel(c.model,capability,client);}
   await client.query(`INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id,updated_by) VALUES($1,$2,$3,$4) ON CONFLICT(organization_id,capability) DO UPDATE SET config_id=$3,revision=enterprise_ai_bindings.revision+1,updated_by=$4,updated_at=now()`,[s.organizationId,capability,b.configId,user.id]);
   await audit(client,user.workspaceId,user.id,'enterprise.ai.binding.'+capability,'enterprise_ai_config',b.configId,request.requestId);
  });return ok(request,await enterpriseAiView(user.workspaceId,true));
 });
 app.post<{Body:{apiKey?:string;configId?:string;expectedRevision?:number}}>('/api/v1/enterprise/ai/models',{schema:{body:body({apiKey,configId:uuidSchema,expectedRevision:revision})}},async request=>{
  const user=await tenantAdmin(request),s=await scope(user.workspaceId),b=request.body,c=b.configId?await configRow(s.organizationId,b.configId):null;
  if(c&&c.revision!==b.expectedRevision)throw new HttpError(409,'AI_CONFIG_CHANGED','配置已更新，请重新打开');
  const key=b.apiKey?keyValue(b.apiKey):c?.secret?decryptSecret(c.secret):null;
  if(!key)throw new HttpError(409,'ENTERPRISE_AI_NOT_CONFIGURED','请输入 API Key 或选择已有配置');
  const result=await probeOpenAiModels(ENTERPRISE_AI_ORIGIN,key),catalog=(await query('SELECT model,capabilities,enabled FROM enterprise_model_catalog'))?.rows??[];
  const models=[...new Set(result.models.map(m=>m.id).filter(id=>id.length<=200))].sort();
  const view={durationMs:result.durationMs,total:models.length,items:models.map(model=>({model,capabilities:catalog.find(c=>c.model===model)?.capabilities??[],enabled:catalog.find(c=>c.model===model)?.enabled??true})),unreviewed:models.filter(model=>!catalog.some(c=>c.model===model)),disabled:models.filter(model=>catalog.some(c=>c.model===model&&!c.enabled))};
  if(c&&!b.apiKey)await query('UPDATE enterprise_ai_configs SET last_detected_at=now(),last_detection=$3 WHERE id=$1 AND organization_id=$2 AND revision=$4 AND deleted_at IS NULL',[c.id,s.organizationId,JSON.stringify({durationMs:view.durationMs,total:view.total,modelListed:models.includes(c.model)}),c.revision]);
  return ok(request,view);
 });
 app.post<{Params:{id:string};Body:{expectedRevision:number;capability:EnterpriseCapability;confirmCost:boolean}}>('/api/v1/enterprise/ai/configs/:id/validate',{schema:{params:idParams,body:body({expectedRevision:revision,capability:{enum:[...enterpriseCapabilities]},confirmCost:{const:true}},['expectedRevision','capability','confirmCost'])}},async request=>{
  const user=await tenantAdmin(request),s=await scope(user.workspaceId),c=await configRow(s.organizationId,request.params.id),b=request.body;
  if(c.revision!==b.expectedRevision)throw new HttpError(409,'AI_CONFIG_CHANGED','配置已更新，请重新打开');
  if(!s.enabled||!c.enabled||!c.secret||!c.model)throw new HttpError(409,'AI_CONFIG_INCOMPLETE','请先启用企业 AI 并补全配置');
  await checkEnterpriseModel(c.model,b.capability);
  if(['video_generation','reference_image_edit'].includes(b.capability))throw new HttpError(409,'AI_VALIDATION_REQUIRES_TASK','该用途需要真实素材与生成任务验证，模型检测不代表生成能力通过');
  const visual=b.capability==='video_analysis';
  const content=visual?[{type:'text',text:'Describe the image color in one word.'},{type:'image_url',image_url:{url:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAANklEQVRIie3WuQkAQAwDwem/aV0VhgsWnAuMnjVOTwJ6kVy0gqaqWG2qwVmTKaoQeAkdfU3XDzLD/C7nwdQVAAAAAElFTkSuQmCC'}}]:'Reply with OK.';
  let passed=false;
  try {const response=await fetch(ENTERPRISE_AI_ORIGIN+'/v1/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{'Content-Type':'application/json',Authorization:'Bearer '+decryptSecret(c.secret)},body:JSON.stringify({model:c.model,messages:[{role:'user',content}],max_tokens:32,stream:false})});
   const raw=await validationResponse(response);if(raw.length<65536&&response.ok){const data=JSON.parse(raw);passed=typeof data.choices?.[0]?.message?.content==='string'&&Boolean(data.choices[0].message.content.trim());}
  }catch{/* Never expose echoed credentials or provider response bodies. */}
  await withTransaction(async client=>{const current=await lock(client,user.workspaceId),fresh=await configRow(current.organizationId,c.id,client);
   if(fresh.revision!==c.revision||current.revision!==s.revision)throw new HttpError(409,'AI_CONFIG_CHANGED','验证期间配置已变更，结果未生效');
   await client.query('UPDATE enterprise_ai_configs SET validations=validations||$2::jsonb WHERE id=$1',[c.id,JSON.stringify({[b.capability]:{status:passed?'passed':'failed',at:new Date().toISOString()}})]);
   await audit(client,user.workspaceId,user.id,'enterprise.ai.validate.'+b.capability,'enterprise_ai_config',c.id,request.requestId);
  });
  if(!passed)throw new HttpError(502,'AI_CAPABILITY_VALIDATION_FAILED','上游未通过实际调用验证，请核对模型、密钥权限及额度');
  return ok(request,await enterpriseAiView(user.workspaceId,true));
 });
}
