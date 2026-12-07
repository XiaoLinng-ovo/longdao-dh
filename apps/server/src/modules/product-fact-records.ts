import type { FastifyInstance } from 'fastify';
import { query,withTransaction } from '../infrastructure/postgres.js';
import { workspaceUser,writerRoles,HttpError,audit } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { buildProductFactPack,requireProductFactPack,requiresDatedProductEvidence,type ProductFactRecord } from '../infrastructure/product-fact-pack.js';
import type { ProductBrief } from '../infrastructure/original-plan.js';
import type { PoolClient } from 'pg';
import {registerProductFactSourceRoutes} from './product-fact-sources.js';

export async function loadProductFactRecords(workspaceId:string,productId:string,client?:PoolClient) {
  if(client)await client.query('SELECT id FROM products WHERE id=$1 AND workspace_id=$2 FOR SHARE',[productId,workspaceId]);
  const execute=client?client.query.bind(client):query;
  const records=(await execute<ProductFactRecord>(
    'SELECT id,workspace_id AS "workspaceId",product_id AS "productId",sku_key AS "skuKey",attribute,value,unit,fact_text AS "factText",source_kind AS "sourceKind",source_ref AS "sourceRef",observed_at::text AS "observedAt",valid_from::text AS "validFrom",valid_until::text AS "validUntil",dynamic,status,revision FROM product_fact_records WHERE workspace_id=$1 AND product_id=$2 ORDER BY created_at,id LIMIT 501',
    [workspaceId,productId]))?.rows??[];
  if(records.length>500)throw new HttpError(409,'PRODUCT_FACT_LIMIT','单商品事实记录超出处理预算，未截断后继续判断');
  return records;
}
export async function loadProductFactPack(workspaceId:string,productId:string,brief:ProductBrief,skuKey?:string,client?:PoolClient) {
  return buildProductFactPack({workspaceId,productId,brief,skuKey,records:await loadProductFactRecords(workspaceId,productId,client)});
}

export async function assertTaskProductFactsCurrent(client:PoolClient,workspaceId:string,taskId:string) {
  const task=(await client.query('SELECT product_id,parameters,input_snapshot FROM generation_tasks WHERE id=$1 AND workspace_id=$2 FOR SHARE',[taskId,workspaceId])).rows[0];
  if(!task)throw new HttpError(404,'GENERATION_NOT_FOUND');
  const fingerprint=task.parameters?.productFactPackFingerprint;
  // Tasks created before the fact policy retain their original paid-job contract.
  if(fingerprint===undefined)return;
  const snapshot=task.input_snapshot,pack=snapshot?.productFactPack;
  if(typeof fingerprint!=='string'||!task.product_id||!pack||pack.version!==1||pack.workspaceId!==workspaceId||pack.productId!==task.product_id||pack.fingerprint!==fingerprint||!snapshot.brief)
    throw new HttpError(409,'PRODUCT_FACT_SNAPSHOT_INVALID','商品事实快照不完整，已停止新镜头提交');
  const current=await loadProductFactPack(workspaceId,task.product_id,snapshot.brief,pack.skuKey,client);
  if(task.parameters?.draftFirstVersion!==1)requireProductFactPack(current);
  if(current.fingerprint!==fingerprint)throw new HttpError(409,'PRODUCT_FACT_CHANGED','商品事实已变化，已停止新镜头提交；已付费镜头仍可取回');
}

export async function registerProductFactRoutes(app:FastifyInstance) {
  await registerProductFactSourceRoutes(app);
  const params={type:'object',additionalProperties:false,required:['productId'],properties:{productId:{type:'string',format:'uuid'}}};
  app.get<{Params:{productId:string}}>('/api/v1/products/:productId/fact-records',{schema:{params}},async request=>{
    const user=await workspaceUser(request);
    if(!(await query('SELECT id FROM products WHERE id=$1 AND workspace_id=$2',[request.params.productId,user.workspaceId]))?.rowCount)throw new HttpError(404,'PRODUCT_NOT_FOUND');
    return ok(request,{records:await loadProductFactRecords(user.workspaceId,request.params.productId),canEdit:writerRoles.includes(user.role)});
  });
  app.put<{Params:{productId:string;factId:string};Body:Omit<ProductFactRecord,'id'|'workspaceId'|'productId'|'revision'> & {expectedRevision:number}}>(
    '/api/v1/products/:productId/fact-records/:factId',{schema:{params:{...params,required:['productId','factId'],properties:{...params.properties,factId:{type:'string',format:'uuid'}}},
      body:{type:'object',additionalProperties:false,required:['skuKey','attribute','value','unit','factText','sourceKind','sourceRef','observedAt','validFrom','validUntil','dynamic','status','expectedRevision'],properties:{
        skuKey:{type:'string',maxLength:120},attribute:{type:'string',minLength:1,maxLength:100},value:{type:'string',minLength:1,maxLength:400},unit:{type:'string',maxLength:40},factText:{type:'string',minLength:1,maxLength:400},
        sourceKind:{enum:['catalog','authorized-document','first-party','operator-confirmed']},sourceRef:{type:'string',minLength:1,maxLength:500},
        observedAt:{type:'string',format:'date-time'},validFrom:{type:'string',format:'date-time'},validUntil:{anyOf:[{type:'string',format:'date-time'},{type:'null'}]},
        dynamic:{type:'boolean'},status:{enum:['candidate','verified','conflict','revoked']},expectedRevision:{type:'integer',minimum:0}}}}},async request=>{
      const user=await workspaceUser(request,writerRoles),body=request.body;
      if(!body.attribute.trim()||!body.value.trim()||!body.factText.trim()||!body.sourceRef.trim()||
        ((body.dynamic||requiresDatedProductEvidence(body.factText))&&(!body.dynamic||!body.validUntil))||(body.validUntil&&Date.parse(body.validUntil)<=Date.parse(body.validFrom))||Date.parse(body.observedAt)>Date.now()+60000)
        throw new HttpError(400,'PRODUCT_FACT_INVALID','事实正文、来源或有效期不完整；动态价格和库存必须有截止时间');
      return ok(request,await withTransaction(async c=>{
        if(!(await c.query("SELECT id FROM products WHERE id=$1 AND workspace_id=$2 AND status='active' FOR UPDATE",[request.params.productId,user.workspaceId])).rowCount)throw new HttpError(404,'PRODUCT_NOT_FOUND');
        const old=(await c.query('SELECT revision FROM product_fact_records WHERE id=$1 AND product_id=$2 AND workspace_id=$3 FOR UPDATE',[request.params.factId,request.params.productId,user.workspaceId])).rows[0];
        if(!old&&(await c.query<{count:number}>('SELECT count(*)::int AS count FROM product_fact_records WHERE workspace_id=$1 AND product_id=$2',[user.workspaceId,request.params.productId])).rows[0].count>=500)
          throw new HttpError(409,'PRODUCT_FACT_LIMIT','单商品事实记录已达到预算上限，请更新已有记录或由管理员整理历史资料');
        if((old?.revision??0)!==body.expectedRevision)throw new HttpError(409,'PRODUCT_FACT_CHANGED','商品事实版本已变化，请刷新');
        const values=[request.params.factId,user.workspaceId,request.params.productId,body.skuKey.trim(),body.attribute.trim(),body.value.trim(),body.unit.trim(),body.factText.trim(),
          body.sourceKind,body.sourceRef.trim(),body.observedAt,body.validFrom,body.validUntil,body.dynamic,body.status,user.id];
        const result=old?await c.query('UPDATE product_fact_records SET sku_key=$4,attribute=$5,value=$6,unit=$7,fact_text=$8,source_kind=$9,source_ref=$10,observed_at=$11,valid_from=$12,valid_until=$13,dynamic=$14,status=$15,updated_by=$16,revision=revision+1,updated_at=now() WHERE id=$1 AND workspace_id=$2 AND product_id=$3 RETURNING revision',values):
          await c.query('INSERT INTO product_fact_records(id,workspace_id,product_id,sku_key,attribute,value,unit,fact_text,source_kind,source_ref,observed_at,valid_from,valid_until,dynamic,status,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT(id) DO NOTHING RETURNING revision',values);
        if(!result.rowCount)throw new HttpError(409,'PRODUCT_FACT_CHANGED');
        await audit(c,user.workspaceId,user.id,'product.fact.update','product',request.params.productId,request.requestId);
        return{id:request.params.factId,revision:result.rows[0].revision};
      }));
    });
}
