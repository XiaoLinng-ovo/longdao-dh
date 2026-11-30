import type {FastifyInstance} from 'fastify';
import type {PoolClient} from 'pg';
import {randomUUID} from 'node:crypto';
import {query,withTransaction} from '../infrastructure/postgres.js';
import {workspaceUser,HttpError,audit} from '../infrastructure/http.js';
import {ok} from '../types.js';
import {normalizeFactSourceBatch,type FactSourceGrant,type FactSourceBatch} from '../infrastructure/product-fact-ingestion.js';

const administrators=['tenant_admin','platform_admin'];
const grantFields='id,source_kind AS "sourceKind",source_ref AS "sourceRef",allowed_sku_keys AS "allowedSkuKeys",allowed_attributes AS "allowedAttributes",expires_at::text AS "expiresAt",status,revision,sequence';
async function product(client:PoolClient,workspaceId:string,productId:string){
  if(!(await client.query("SELECT id FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR UPDATE",[workspaceId,productId])).rowCount)throw new HttpError(404,'PRODUCT_NOT_FOUND');
}
const params={type:'object',additionalProperties:false,required:['productId'],properties:{productId:{type:'string',format:'uuid'}}};
const sourceParams={...params,required:['productId','sourceId'],properties:{...params.properties,sourceId:{type:'string',format:'uuid'}}};
const date={type:'string',format:'date-time'};
const factSchema={type:'object',additionalProperties:false,required:['factKey','skuKey','attribute','value','unit','factText','validFrom','validUntil','dynamic'],properties:{
  factKey:{type:'string',minLength:1,maxLength:120},skuKey:{type:'string',maxLength:120},attribute:{type:'string',minLength:1,maxLength:100},value:{type:'string',minLength:1,maxLength:400},unit:{type:'string',maxLength:40},factText:{type:'string',minLength:1,maxLength:400},validFrom:date,validUntil:{anyOf:[date,{type:'null'}]},dynamic:{type:'boolean'}}};

export async function registerProductFactSourceRoutes(app:FastifyInstance){
  app.get<{Params:{productId:string;sourceId:string;ingestionId:string}}>('/api/v1/products/:productId/fact-sources/:sourceId/ingestions/:ingestionId',{
    schema:{params:{...sourceParams,required:[...sourceParams.required,'ingestionId'],properties:{...sourceParams.properties,ingestionId:{type:'string',format:'uuid'}}}},
  },async request=>{
    const user=await workspaceUser(request,administrators),{productId,sourceId,ingestionId}=request.params;
    const result=await query('SELECT id,source_revision AS "sourceRevision",sequence,document_ref AS "documentRef",declared_document_sha256 AS "declaredDocumentSha256",payload_sha256 AS "payloadSha256",authorization_snapshot AS "authorizationSnapshot",submitted_payload AS "submittedPayload",payload,result,created_at AS "createdAt" FROM product_fact_source_ingestions WHERE workspace_id=$1 AND product_id=$2 AND source_id=$3 AND id=$4',[user.workspaceId,productId,sourceId,ingestionId]);
    if(!result?.rows[0])throw new HttpError(404,'PRODUCT_SOURCE_INGESTION_NOT_FOUND');
    return ok(request,{ingestion:result.rows[0]});
  });
  app.get<{Params:{productId:string}}>('/api/v1/products/:productId/fact-sources',{schema:{params}},async request=>{
    const user=await workspaceUser(request);
    if(!(await query('SELECT id FROM products WHERE workspace_id=$1 AND id=$2',[user.workspaceId,request.params.productId]))?.rowCount)throw new HttpError(404,'PRODUCT_NOT_FOUND');
    const sources=(await query('SELECT '+grantFields+' FROM product_fact_source_grants WHERE workspace_id=$1 AND product_id=$2 ORDER BY created_at,id LIMIT 51',[user.workspaceId,request.params.productId]))?.rows??[];
    if(sources.length>50)throw new HttpError(409,'PRODUCT_SOURCE_LIMIT');
    return ok(request,{sources,canEdit:administrators.includes(user.role)});
  });
  app.put<{Params:{productId:string;sourceId:string};Body:Omit<FactSourceGrant,'id'|'revision'|'sequence'>&{expectedRevision:number}}>(
    '/api/v1/products/:productId/fact-sources/:sourceId',{schema:{params:sourceParams,body:{type:'object',additionalProperties:false,required:['sourceKind','sourceRef','allowedSkuKeys','allowedAttributes','expiresAt','status','expectedRevision'],properties:{
      sourceKind:{enum:['catalog','authorized-document','first-party']},sourceRef:{type:'string',minLength:1,maxLength:180},allowedSkuKeys:{type:'array',minItems:1,maxItems:100,uniqueItems:true,items:{type:'string',maxLength:120}},allowedAttributes:{type:'array',minItems:1,maxItems:100,uniqueItems:true,items:{type:'string',minLength:1,maxLength:100}},expiresAt:date,status:{enum:['active','revoked']},expectedRevision:{type:'integer',minimum:0}}}}},async request=>{
      const user=await workspaceUser(request,administrators),body=request.body;
      const skuKeys=body.allowedSkuKeys.map(key=>key.trim()).sort(),attributes=body.allowedAttributes.map(key=>key.trim()).sort();
      if(!body.sourceRef.trim()||!attributes.every(Boolean)||new Set(skuKeys).size!==skuKeys.length||new Set(attributes).size!==attributes.length||[body.sourceRef,...skuKeys,...attributes].some(value=>/[\u0000-\u001f]/.test(value))||
        (body.status==='active'&&(Date.parse(body.expiresAt)<=Date.now()||Date.parse(body.expiresAt)>Date.now()+366*86400000)))throw new HttpError(400,'PRODUCT_SOURCE_INVALID','授权范围必须明确，有效期最多366天');
      return ok(request,await withTransaction(async client=>{
        await product(client,user.workspaceId,request.params.productId);
        const old=(await client.query<FactSourceGrant>('SELECT '+grantFields+' FROM product_fact_source_grants WHERE workspace_id=$1 AND product_id=$2 AND id=$3 FOR UPDATE',[user.workspaceId,request.params.productId,request.params.sourceId])).rows[0];
        if((old?.revision??0)!==body.expectedRevision)throw new HttpError(409,'PRODUCT_SOURCE_CHANGED','来源授权已变化，请刷新后重新编辑');
        if(!old&&(await client.query('SELECT count(*)::int AS n FROM product_fact_source_grants WHERE workspace_id=$1 AND product_id=$2',[user.workspaceId,request.params.productId])).rows[0].n>=50)throw new HttpError(409,'PRODUCT_SOURCE_LIMIT');
        const values=[request.params.sourceId,user.workspaceId,request.params.productId,body.sourceKind,body.sourceRef.trim(),skuKeys,attributes,body.expiresAt,body.status,user.id];
        const updated=old?await client.query('UPDATE product_fact_source_grants SET source_kind=$4,source_ref=$5,allowed_sku_keys=$6,allowed_attributes=$7,expires_at=$8,status=$9,updated_by=$10,revision=revision+1,updated_at=now() WHERE id=$1 AND workspace_id=$2 AND product_id=$3 RETURNING '+grantFields,values):
          await client.query('INSERT INTO product_fact_source_grants(id,workspace_id,product_id,source_kind,source_ref,allowed_sku_keys,allowed_attributes,expires_at,status,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO NOTHING RETURNING '+grantFields,values);
        if(!updated.rowCount)throw new HttpError(409,'PRODUCT_SOURCE_CHANGED','来源授权已变化，未覆盖现有记录');
        // An authorization revision never silently renews old claims under a new trust scope.
        if(old){
          await client.query("UPDATE product_fact_records f SET status='revoked',revision=revision+1,updated_by=$4,updated_at=now() FROM product_fact_source_items i WHERE i.workspace_id=$1 AND i.product_id=$2 AND i.source_id=$3 AND f.id=i.fact_id AND f.workspace_id=i.workspace_id AND f.product_id=i.product_id",[user.workspaceId,request.params.productId,request.params.sourceId,user.id]);
          await client.query('UPDATE product_fact_source_items i SET fact_revision=f.revision FROM product_fact_records f WHERE i.workspace_id=$1 AND i.product_id=$2 AND i.source_id=$3 AND f.id=i.fact_id AND f.workspace_id=i.workspace_id AND f.product_id=i.product_id',[user.workspaceId,request.params.productId,request.params.sourceId]);
        }
        await audit(client,user.workspaceId,user.id,'product.fact-source.authorize','product',request.params.productId,request.requestId);
        return {source:updated.rows[0]};
      }));
    });
  app.post<{Params:{productId:string;sourceId:string};Body:FactSourceBatch}>(
    '/api/v1/products/:productId/fact-sources/:sourceId/ingestions',{schema:{params:sourceParams,body:{type:'object',additionalProperties:false,required:['requestKey','expectedSourceRevision','expectedSequence','documentRef','declaredDocumentSha256','observedAt','facts','revokeKeys'],properties:{
      requestKey:{type:'string',format:'uuid'},expectedSourceRevision:{type:'integer',minimum:1},expectedSequence:{type:'integer',minimum:0},documentRef:{type:'string',minLength:1,maxLength:180},declaredDocumentSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},observedAt:date,facts:{type:'array',maxItems:100,items:factSchema},revokeKeys:{type:'array',maxItems:100,uniqueItems:true,items:{type:'string',minLength:1,maxLength:120}}}}}},async request=>{
      const user=await workspaceUser(request,administrators),{productId,sourceId}=request.params;
      return ok(request,await withTransaction(async client=>{
        await product(client,user.workspaceId,productId);
        const grant=(await client.query<FactSourceGrant>('SELECT '+grantFields+' FROM product_fact_source_grants WHERE workspace_id=$1 AND product_id=$2 AND id=$3 FOR UPDATE',[user.workspaceId,productId,sourceId])).rows[0];
        if(!grant)throw new HttpError(404,'PRODUCT_SOURCE_NOT_FOUND');
        const batch=normalizeFactSourceBatch(grant,request.body);
        const saved=(await client.query('SELECT payload_sha256,result FROM product_fact_source_ingestions WHERE workspace_id=$1 AND product_id=$2 AND source_id=$3 AND request_key=$4',[user.workspaceId,productId,sourceId,request.body.requestKey])).rows[0];
        if(saved){if(saved.payload_sha256!==batch.payloadSha256)throw new HttpError(409,'PRODUCT_SOURCE_REQUEST_CHANGED','此同步请求号已用于另一批内容，未覆盖原同步回执');return {...saved.result,reused:true};}
        if(grant.sequence!==request.body.expectedSequence)throw new HttpError(409,'PRODUCT_SOURCE_SEQUENCE_CHANGED','已有其他同步完成，请读取最新来源序号，未覆盖新资料');
        const entries=(await client.query<{fact_key:string;fact_id:string;fact_revision:number;revision:number}>('SELECT i.fact_key,i.fact_id,i.fact_revision,f.revision FROM product_fact_source_items i JOIN product_fact_records f ON f.id=i.fact_id AND f.workspace_id=i.workspace_id AND f.product_id=i.product_id WHERE i.workspace_id=$1 AND i.product_id=$2 AND i.source_id=$3',[user.workspaceId,productId,sourceId])).rows;
        const byKey=new Map(entries.map(entry=>[entry.fact_key,entry]));
        for(const key of [...batch.facts.map(fact=>fact.factKey),...batch.revokeKeys]){
          const entry=byKey.get(key);
          if(entry&&entry.fact_revision!==entry.revision)throw new HttpError(409,'PRODUCT_SOURCE_MANUAL_CHANGE','来源事实已有人工作业，未自动覆盖，请先由管理员处理来源归属');
        }
        if(batch.revokeKeys.some(key=>!byKey.has(key)))throw new HttpError(409,'PRODUCT_SOURCE_FACT_NOT_FOUND','请求撤销的记录不属于当前来源，未修改商品事实');
        const count=(await client.query('SELECT count(*)::int AS n FROM product_fact_records WHERE workspace_id=$1 AND product_id=$2',[user.workspaceId,productId])).rows[0].n;
        if(count+batch.facts.filter(fact=>!byKey.has(fact.factKey)).length>500)throw new HttpError(409,'PRODUCT_FACT_LIMIT');
        const imported:{factKey:string;id:string;revision:number}[]=[],revoked:string[]=[];
        for(const fact of batch.facts){
          const old=byKey.get(fact.factKey),id=old?.fact_id??randomUUID();
          const values=[id,user.workspaceId,productId,fact.skuKey,fact.attribute,fact.value,fact.unit,fact.factText,grant.sourceKind,batch.sourceRef,batch.observedAt,fact.validFrom,fact.validUntil,fact.dynamic,user.id];
          const updated=old?await client.query("UPDATE product_fact_records SET sku_key=$4,attribute=$5,value=$6,unit=$7,fact_text=$8,source_kind=$9,source_ref=$10,observed_at=$11,valid_from=$12,valid_until=$13,dynamic=$14,status='verified',updated_by=$15,revision=revision+1,updated_at=now() WHERE id=$1 AND workspace_id=$2 AND product_id=$3 RETURNING revision",values):
            await client.query("INSERT INTO product_fact_records(id,workspace_id,product_id,sku_key,attribute,value,unit,fact_text,source_kind,source_ref,observed_at,valid_from,valid_until,dynamic,status,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'verified',$15) RETURNING revision",values);
          const revision=updated.rows[0].revision;
          await client.query('INSERT INTO product_fact_source_items(workspace_id,product_id,source_id,fact_key,fact_id,fact_revision) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(source_id,fact_key) DO UPDATE SET fact_revision=EXCLUDED.fact_revision',[user.workspaceId,productId,sourceId,fact.factKey,id,revision]);
          imported.push({factKey:fact.factKey,id,revision});
        }
        for(const key of batch.revokeKeys){
          const entry=byKey.get(key)!;
          const updated=await client.query("UPDATE product_fact_records SET status='revoked',revision=revision+1,updated_by=$4,updated_at=now() WHERE id=$1 AND workspace_id=$2 AND product_id=$3 RETURNING revision",[entry.fact_id,user.workspaceId,productId,user.id]);
          await client.query('UPDATE product_fact_source_items SET fact_revision=$4 WHERE source_id=$1 AND fact_key=$2 AND workspace_id=$3',[sourceId,key,user.workspaceId,updated.rows[0].revision]);
          revoked.push(entry.fact_id);
        }
        const result={id:randomUUID(),sourceId,sourceRevision:grant.revision,sequence:grant.sequence+1,imported,revoked,reused:false};
        await client.query('INSERT INTO product_fact_source_ingestions(id,workspace_id,product_id,source_id,request_key,payload_sha256,declared_document_sha256,document_ref,source_revision,authorization_snapshot,submitted_payload,payload,sequence,result,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13,$14::jsonb,$15)',[result.id,user.workspaceId,productId,sourceId,request.body.requestKey,batch.payloadSha256,batch.declaredDocumentSha256,batch.documentRef,grant.revision,JSON.stringify(grant),JSON.stringify(request.body),JSON.stringify(batch),result.sequence,JSON.stringify(result),user.id]);
        await client.query('UPDATE product_fact_source_grants SET sequence=$4,updated_at=now() WHERE workspace_id=$1 AND product_id=$2 AND id=$3',[user.workspaceId,productId,sourceId,result.sequence]);
        await audit(client,user.workspaceId,user.id,'product.fact-source.ingest','product',productId,request.requestId);
        return result;
      }));
    });
}
