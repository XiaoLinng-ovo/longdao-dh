import type { FastifyInstance } from 'fastify';
import { query } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser } from '../infrastructure/http.js';
import { ok } from '../types.js';
import {registerReferenceVideoAuthorization} from './reference-video-authorization.js';

export async function registerReferenceVideoDiagnostics(app:FastifyInstance) {
  await registerReferenceVideoAuthorization(app);
  app.get('/api/v1/fission-pipeline/analysis-policy/native-video',{
    schema:{querystring:{type:'object',additionalProperties:false,properties:{}}},
  },async(request,reply)=>{
    const user=await workspaceUser(request);
    if(user.role!=='tenant_admin'&&!user.isPlatformAdmin)throw new HttpError(403,'REFERENCE_VIDEO_ADMIN_REQUIRED');
    // Fastify can remove unknown query keys during validation; inspect the original URL as well.
    if(new URL(request.raw.url??request.url,'http://localhost').searchParams.size>0)
      throw new HttpError(400,'REFERENCE_VIDEO_QUERY_UNSUPPORTED');
    // Report from one database snapshot. Never return credentials, media, raw provider output or proof files.
    const result=await query<{diagnostics:unknown}>(
      `SELECT jsonb_build_object(
        'version',1,'generatedAt',now(),'workspaceId',w.id,
        'status',CASE
          WHEN v.workspace_id IS NULL THEN 'not-configured'
          WHEN NOT v.enabled THEN 'disabled'
          WHEN o.status<>'active' THEN 'organization-inactive'
          WHEN v.valid_until<=now() THEN 'expired'
          WHEN s.organization_id IS NULL OR NOT s.enabled THEN 'enterprise-disabled'
          WHEN c.id IS NULL OR NOT c.enabled OR c.deleted_at IS NOT NULL OR c.secret IS NULL THEN 'source-unavailable'
          WHEN c.runtime_revision<>v.source_revision THEN 'source-changed'
          WHEN s.revision<>v.enterprise_revision THEN 'enterprise-changed'
          WHEN b.config_id IS DISTINCT FROM v.source_config_id OR b.revision IS DISTINCT FROM v.binding_revision THEN 'binding-changed'
          ELSE 'ready' END,
        'enabled',coalesce(v.enabled,false),'revision',coalesce(v.revision,0),
        'validUntil',v.valid_until,'protocol','dashscope-video-url-v1',
        'evidenceRecorded',v.compatibility_sha256 IS NOT NULL AND v.outbound_authorization_sha256 IS NOT NULL,
        'evidenceAuthenticityVerified',false,'continuousMotionVerified',false,
        'automaticEnrollment',false,'writeAvailable',true,
        'limits',jsonb_build_object('proxyFps',8,'sampleFps',2,'maxClipSeconds',60,'maxClipBytes',8388608)
      ) AS diagnostics
      FROM workspaces w JOIN organizations o ON o.id=w.organization_id
      LEFT JOIN reference_video_semantic_settings v ON v.workspace_id=w.id AND v.organization_id=o.id
      LEFT JOIN enterprise_ai_settings s ON s.organization_id=o.id
      LEFT JOIN enterprise_ai_configs c ON c.id=v.source_config_id AND c.organization_id=o.id
      LEFT JOIN enterprise_ai_bindings b ON b.organization_id=o.id AND b.capability='video_analysis'
      WHERE w.id=$1`,[user.workspaceId]);
    if(!result?.rows[0])throw new HttpError(404,'WORKSPACE_NOT_FOUND');
    reply.header('Cache-Control','private, no-store');
    return ok(request,result.rows[0].diagnostics);
  });
}
