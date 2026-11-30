import type { PoolClient } from 'pg';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { validateReferenceVideoPolicy, type ReferenceVideoPolicy } from '../infrastructure/reference-video-policy.js';
import type { PlatformCapabilityConfig } from '../infrastructure/ai-providers/platform-config.js';

async function lockAdministrator(c:PoolClient,workspaceId:string,actorId:string){
  const organization=(await c.query("SELECT w.organization_id FROM workspaces w JOIN organizations o ON o.id=w.organization_id AND o.status='active' JOIN memberships m ON m.workspace_id=w.id AND m.user_id=$2 AND m.status='active' JOIN users u ON u.id=m.user_id AND u.lifecycle_status='active' WHERE w.id=$1 AND (m.role='tenant_admin' OR EXISTS(SELECT 1 FROM platform_administrators p WHERE p.user_id=u.id)) AND NOT EXISTS(SELECT 1 FROM user_access_policies p WHERE p.user_id=u.id AND (p.status<>'active' OR NOT p.can_use_platform)) FOR SHARE OF w,o,m,u",[workspaceId,actorId])).rows[0]?.organization_id;
  if(!organization)throw new HttpError(403,'REFERENCE_VIDEO_ADMIN_REQUIRED');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['reference-video:'+workspaceId]);
  return String(organization);
}

/** Explicit declaration only. Neither this service nor its UI tests a provider or verifies evidence authenticity. */
export async function authorizeReferenceVideo(input: { workspaceId: string; actorId: string; sourceConfigId: string;
  sourceRevision: number; bindingRevision: number; enterpriseRevision: number; expectedRevision: number;
  compatibilitySha256: string; outboundAuthorizationSha256: string; validUntil: string; enabled: boolean }) {
  validateReferenceVideoPolicy({version:1,protocol:'dashscope-video-url-v1',workspaceId:input.workspaceId,
    sourceConfigId:input.sourceConfigId,sourceRevision:input.sourceRevision,bindingRevision:input.bindingRevision,
    enterpriseRevision:input.enterpriseRevision,revision:input.expectedRevision+1,sampleFps:2,proxyFps:8,
    maxClipSeconds:60,maxClipBytes:8388608,compatibilitySha256:input.compatibilitySha256,outboundAuthorizationSha256:input.outboundAuthorizationSha256});
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 || typeof input.enabled !== 'boolean'
    || !Number.isFinite(Date.parse(input.validUntil)) || input.enabled && Date.parse(input.validUntil)<=Date.now())
    throw new HttpError(409,'REFERENCE_VIDEO_AUTHORIZATION_INVALID');
  return withTransaction(async c => {
    const organization=await lockAdministrator(c,input.workspaceId,input.actorId);
    const current=(await c.query('SELECT revision FROM reference_video_semantic_settings WHERE workspace_id=$1 FOR UPDATE',[input.workspaceId])).rows[0];
    if ((current?.revision??0)!==input.expectedRevision) throw new HttpError(409,'REFERENCE_VIDEO_SETTING_CHANGED');
    const selection=(await c.query("SELECT 1 FROM enterprise_ai_configs c JOIN enterprise_ai_bindings b ON b.organization_id=c.organization_id AND b.config_id=c.id AND b.capability='video_analysis' JOIN enterprise_ai_settings s ON s.organization_id=c.organization_id WHERE c.organization_id=$1 AND c.id=$2 AND c.runtime_revision=$3 AND b.revision=$4 AND s.revision=$5 AND c.enabled AND c.deleted_at IS NULL AND c.secret IS NOT NULL AND s.enabled FOR SHARE OF c,b,s",[organization,input.sourceConfigId,input.sourceRevision,input.bindingRevision,input.enterpriseRevision])).rowCount;
    if (input.enabled && !selection) throw new HttpError(409,'REFERENCE_VIDEO_SOURCE_CHANGED');
    const row=(await c.query('INSERT INTO reference_video_semantic_settings(workspace_id,organization_id,source_config_id,source_revision,binding_revision,enterprise_revision,enabled,compatibility_sha256,outbound_authorization_sha256,valid_until,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(workspace_id) DO UPDATE SET source_config_id=EXCLUDED.source_config_id,source_revision=EXCLUDED.source_revision,binding_revision=EXCLUDED.binding_revision,enterprise_revision=EXCLUDED.enterprise_revision,enabled=EXCLUDED.enabled,compatibility_sha256=EXCLUDED.compatibility_sha256,outbound_authorization_sha256=EXCLUDED.outbound_authorization_sha256,valid_until=EXCLUDED.valid_until,updated_by=EXCLUDED.updated_by,revision=reference_video_semantic_settings.revision+1,updated_at=now() RETURNING revision',[input.workspaceId,organization,input.sourceConfigId,input.sourceRevision,input.bindingRevision,input.enterpriseRevision,input.enabled,input.compatibilitySha256,input.outboundAuthorizationSha256,input.validUntil,input.actorId])).rows[0];
    await c.query("INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,result,details) VALUES($1,$2,'fission.reference-video.authorize','workspace',$1,'success',$3::jsonb)",[input.workspaceId,input.actorId,JSON.stringify({revision:row.revision,enabled:input.enabled,sourceConfigId:input.sourceConfigId,sourceRevision:input.sourceRevision,compatibilitySha256:input.compatibilitySha256,outboundAuthorizationSha256:input.outboundAuthorizationSha256,validUntil:input.validUntil})]);
    return {revision:Number(row.revision)};
  });
}

export async function disableReferenceVideo(input:{workspaceId:string;actorId:string;expectedRevision:number}){
  if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<1)throw new HttpError(409,'REFERENCE_VIDEO_AUTHORIZATION_INVALID');
  return withTransaction(async c=>{
    const organization=await lockAdministrator(c,input.workspaceId,input.actorId);
    const row=(await c.query('SELECT revision FROM reference_video_semantic_settings WHERE workspace_id=$1 AND organization_id=$2 FOR UPDATE',[input.workspaceId,organization])).rows[0];
    if(!row||row.revision!==input.expectedRevision)throw new HttpError(409,'REFERENCE_VIDEO_SETTING_CHANGED');
    const saved=(await c.query('UPDATE reference_video_semantic_settings SET enabled=false,revision=revision+1,updated_by=$2,updated_at=now() WHERE workspace_id=$1 RETURNING revision',[input.workspaceId,input.actorId])).rows[0];
    await c.query("INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,result,details) VALUES($1,$2,'fission.reference-video.disable','workspace',$1,'success',$3::jsonb)",[input.workspaceId,input.actorId,JSON.stringify({revision:saved.revision,enabled:false})]);
    return {revision:Number(saved.revision)};
  });
}

export async function readReferenceVideoAuthorization(workspaceId:string){
  const result=await query<{settings:unknown}>(
    "SELECT jsonb_build_object('version',1,'workspaceId',w.id,'revision',coalesce(v.revision,0),'protocol','dashscope-video-url-v1','evidenceAuthenticityVerified',false,'continuousMotionVerified',false,'automaticEnrollment',false,"+
    "'selection',CASE WHEN s.enabled AND c.enabled AND c.deleted_at IS NULL AND c.secret IS NOT NULL THEN jsonb_build_object('sourceConfigId',c.id,'sourceRevision',c.runtime_revision,'bindingRevision',b.revision,'enterpriseRevision',s.revision,'name',c.name,'model',c.model) ELSE NULL END,"+
    "'authorization',CASE WHEN v.workspace_id IS NOT NULL THEN jsonb_build_object('enabled',v.enabled,'sourceConfigId',v.source_config_id,'sourceRevision',v.source_revision,'bindingRevision',v.binding_revision,'enterpriseRevision',v.enterprise_revision,'compatibilitySha256',v.compatibility_sha256,'outboundAuthorizationSha256',v.outbound_authorization_sha256,'validUntil',v.valid_until) ELSE NULL END) AS settings "+
    "FROM workspaces w JOIN organizations o ON o.id=w.organization_id AND o.status='active' LEFT JOIN reference_video_semantic_settings v ON v.workspace_id=w.id AND v.organization_id=o.id LEFT JOIN enterprise_ai_settings s ON s.organization_id=o.id LEFT JOIN enterprise_ai_bindings b ON b.organization_id=o.id AND b.capability='video_analysis' LEFT JOIN enterprise_ai_configs c ON c.id=b.config_id AND c.organization_id=o.id WHERE w.id=$1",[workspaceId]);
  if(!result?.rows[0])throw new HttpError(404,'WORKSPACE_NOT_FOUND');
  return result.rows[0].settings;
}

export async function readReferenceVideoSnapshot(workspaceId: string, client?: PoolClient,strictEnabled=false): Promise<ReferenceVideoPolicy|null> {
  const sql="SELECT v.* FROM reference_video_semantic_settings v JOIN workspaces w ON w.id=v.workspace_id AND w.organization_id=v.organization_id JOIN organizations o ON o.id=w.organization_id AND o.status='active' JOIN enterprise_ai_settings s ON s.organization_id=o.id AND s.enabled AND s.revision=v.enterprise_revision JOIN enterprise_ai_configs c ON c.organization_id=o.id AND c.id=v.source_config_id AND c.enabled AND c.deleted_at IS NULL AND c.secret IS NOT NULL AND c.runtime_revision=v.source_revision JOIN enterprise_ai_bindings b ON b.organization_id=o.id AND b.config_id=c.id AND b.capability='video_analysis' AND b.revision=v.binding_revision WHERE v.workspace_id=$1 AND v.enabled AND v.valid_until>now()";
  const row=(client?await client.query(sql,[workspaceId]):await query(sql,[workspaceId]))?.rows[0];
  if (!row) {
    if(strictEnabled) {
      const sql='SELECT 1 FROM reference_video_semantic_settings WHERE workspace_id=$1 AND enabled';
      const enabled=(client?await client.query(sql,[workspaceId]):await query(sql,[workspaceId]))?.rowCount;
      if(enabled)throw new HttpError(409,'REFERENCE_VIDEO_AUTHORIZATION_UNAVAILABLE','已选择原生视频理解，但协议授权过期、来源已变更或企业已停用，未静默退回静帧解析');
    }
    return null;
  }
  return validateReferenceVideoPolicy({version:1,protocol:'dashscope-video-url-v1',workspaceId,
    sourceConfigId:row.source_config_id,sourceRevision:row.source_revision,bindingRevision:row.binding_revision,
    enterpriseRevision:row.enterprise_revision,revision:row.revision,sampleFps:2,proxyFps:8,maxClipSeconds:60,
    maxClipBytes:8388608,compatibilitySha256:row.compatibility_sha256,outboundAuthorizationSha256:row.outbound_authorization_sha256});
}

export async function requireReferenceVideoPolicy(workspaceId:string,value:unknown,config:PlatformCapabilityConfig) {
  const policy=validateReferenceVideoPolicy(value),current=await readReferenceVideoSnapshot(workspaceId);
  if (policy.workspaceId!==workspaceId || !current || Object.keys(current).some(key=>policy[key as keyof ReferenceVideoPolicy]!==current[key as keyof ReferenceVideoPolicy])
    || config.identity.sourceConfigId!==policy.sourceConfigId || config.identity.sourceRevision!==policy.sourceRevision
    || config.identity.bindingRevision!==policy.bindingRevision || config.identity.enterpriseRevision!==policy.enterpriseRevision)
    throw new HttpError(409,'REFERENCE_VIDEO_AUTHORIZATION_CHANGED');
  return policy;
}
