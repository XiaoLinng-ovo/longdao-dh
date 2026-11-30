import type {FastifyInstance,FastifyRequest} from 'fastify';
import {HttpError,workspaceUser} from '../infrastructure/http.js';
import {ok} from '../types.js';
import {authorizeReferenceVideo,disableReferenceVideo,readReferenceVideoAuthorization} from './reference-video-settings.js';

type Enable={enabled:true;expectedRevision:number;sourceConfigId:string;sourceRevision:number;bindingRevision:number;enterpriseRevision:number;
  compatibilitySha256:string;outboundAuthorizationSha256:string;validUntil:string;acknowledged:true};
type Disable={enabled:false;expectedRevision:number};
const enableKeys=['enabled','expectedRevision','sourceConfigId','sourceRevision','bindingRevision','enterpriseRevision','compatibilitySha256','outboundAuthorizationSha256','validUntil','acknowledged'];
function noQuery(request:FastifyRequest){
  if(new URL(request.raw.url??request.url,'http://localhost').searchParams.size)throw new HttpError(400,'REFERENCE_VIDEO_QUERY_UNSUPPORTED');
}
function command(value:unknown):Enable|Disable{
  const body=value as Enable|Disable;
  if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.enabled!=='boolean'
    ||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0)throw new HttpError(400,'REFERENCE_VIDEO_COMMAND_INVALID');
  const keys=body.enabled?enableKeys:['enabled','expectedRevision'];
  if(Object.keys(body).length!==keys.length||Object.keys(body).some(key=>!keys.includes(key)))throw new HttpError(400,'REFERENCE_VIDEO_COMMAND_INVALID');
  if(body.enabled&&(body.acknowledged!==true||typeof body.validUntil!=='string'||!Number.isFinite(Date.parse(body.validUntil))
    ||typeof body.sourceConfigId!=='string'||! /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.sourceConfigId)
    ||![body.sourceRevision,body.bindingRevision,body.enterpriseRevision].every(n=>Number.isSafeInteger(n)&&n>0)
    ||!/(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(body.validUntil)||!body.validUntil.includes('T')
    ||![body.compatibilitySha256,body.outboundAuthorizationSha256].every(hash=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash))))throw new HttpError(400,'REFERENCE_VIDEO_COMMAND_INVALID');
  return body;
}
async function administrator(request:FastifyRequest){
  const user=await workspaceUser(request);
  if(user.role!=='tenant_admin'&&!user.isPlatformAdmin)throw new HttpError(403,'REFERENCE_VIDEO_ADMIN_REQUIRED');
  return user;
}
export async function registerReferenceVideoAuthorization(app:FastifyInstance){
  const endpoint='/api/v1/enterprise/ai/native-video-authorization';
  app.get(endpoint,async(request,reply)=>{
    const user=await administrator(request);noQuery(request);reply.header('Cache-Control','private, no-store');
    return ok(request,await readReferenceVideoAuthorization(user.workspaceId));
  });
  app.put(endpoint,{bodyLimit:4096},async(request,reply)=>{
    const user=await administrator(request);noQuery(request);
    if(!request.headers['x-expected-user-id']||!request.headers['x-expected-workspace-id'])throw new HttpError(409,'SESSION_CONTEXT_REQUIRED','登录账号或工作空间需要重新确认，请刷新页面');
    const body=command(request.body),scope={workspaceId:user.workspaceId,actorId:user.id};
    const result=body.enabled?await authorizeReferenceVideo({...scope,...body,validUntil:new Date(body.validUntil).toISOString()}):await disableReferenceVideo({...scope,expectedRevision:body.expectedRevision});
    reply.header('Cache-Control','private, no-store');
    return ok(request,{version:1,workspaceId:user.workspaceId,revision:result.revision,enabled:body.enabled});
  });
}
