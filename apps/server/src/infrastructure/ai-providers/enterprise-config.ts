import type { PoolClient } from 'pg';
import { query } from '../postgres.js';
import { HttpError } from '../http.js';
import { decryptSecret } from '../../modules/settings/secrets.js';
import type { AiCapability, PlatformCapabilityConfig } from './platform-config.js';

export const ENTERPRISE_AI_ORIGIN = 'https://ai.longdaoec.com';
export const enterpriseCapabilities = ['storyboard','video_analysis','video_generation','transcript_proofread','reference_image_edit'] as const;
export type EnterpriseCapability = typeof enterpriseCapabilities[number];
export type EncryptedKey = { ciphertext: string; iv: string; authTag: string };
export type EnterpriseAiRow = {
 organizationId:string; organizationStatus:string; secret:EncryptedKey|null; keySuffix:string;
 bindings:Partial<Record<EnterpriseCapability,string>>; enabled:boolean; revision:number; updatedAt:Date;
};
export async function readEnterpriseAi(workspaceId:string,client?:PoolClient) {
 const sql=`SELECT o.id AS "organizationId",o.status AS "organizationStatus",s.secret,s.key_suffix AS "keySuffix",
 COALESCE(s.bindings,'{}'::jsonb) AS bindings,COALESCE(s.enabled,false) AS enabled,COALESCE(s.revision,0) AS revision,s.updated_at AS "updatedAt"
 FROM workspaces w JOIN organizations o ON o.id=w.organization_id LEFT JOIN enterprise_ai_settings s ON s.organization_id=o.id WHERE w.id=$1`;
 return (client?await client.query<EnterpriseAiRow>(sql,[workspaceId]):await query<EnterpriseAiRow>(sql,[workspaceId]))?.rows[0]??null;
}
export type EnterpriseConfigRow={id:string;name:string;model:string;secret:EncryptedKey|null;keySuffix:string;enabled:boolean;revision:number;runtimeRevision:number;updatedAt:Date;lastDetectedAt:Date|null;lastDetection:unknown;validations:Record<string,{status:string;at:string}>;legacySourceId:string|null};
export const enterpriseConfigColumns=`id,name,model,secret,key_suffix AS "keySuffix",enabled,revision,runtime_revision AS "runtimeRevision",updated_at AS "updatedAt",last_detected_at AS "lastDetectedAt",last_detection AS "lastDetection",validations,legacy_source_id AS "legacySourceId"`;
export async function checkEnterpriseModel(model:string,capability:EnterpriseCapability,client?:PoolClient) {
 const sql='SELECT capabilities,enabled FROM enterprise_model_catalog WHERE model=$1';
 const entry=(client?await client.query(sql,[model]):await query(sql,[model]))?.rows[0];
 if(entry&&(!entry.enabled||!entry.capabilities.includes(capability))) throw new HttpError(409,'MODEL_CAPABILITY_INVALID','该模型已停用或已知不支持此用途');
 return entry?'known':'unknown';
}
/** Only explicit tenant-owned bindings can select credentials. Unknown models are not a catalog whitelist failure. */
export async function getEnterpriseCapabilityConfig(workspaceId:string,capability:AiCapability,client?:PoolClient):Promise<PlatformCapabilityConfig|null> {
 if(!(enterpriseCapabilities as readonly string[]).includes(capability))throw new HttpError(400,'ENTERPRISE_CAPABILITY_INVALID');
 const settings=await readEnterpriseAi(workspaceId,client);
 if(!settings||settings.organizationStatus!=='active')throw new HttpError(403,'ENTERPRISE_SUSPENDED','企业已停用');
 if(!settings.enabled)return null;
 const sql=`SELECT c.*,c.runtime_revision AS "runtimeRevision",c.updated_at AS "updatedAt",b.revision AS "bindingRevision"
 FROM enterprise_ai_bindings b JOIN enterprise_ai_configs c ON c.id=b.config_id AND c.organization_id=b.organization_id
 WHERE b.organization_id=$1 AND b.capability=$2 AND c.deleted_at IS NULL`;
 const row=(client?await client.query(sql,[settings.organizationId,capability]):await query(sql,[settings.organizationId,capability]))?.rows[0];
 if(!row||!row.enabled||!row.secret||!row.model)return null;
 await checkEnterpriseModel(row.model,capability as EnterpriseCapability,client);
 return {baseUrl:ENTERPRISE_AI_ORIGIN,apiKey:decryptSecret(row.secret),model:row.model,voice:'',identity:{sourceConfigId:row.id,sourceName:row.name,sourceRevision:row.runtimeRevision,configUpdatedAt:row.updatedAt,bindingRevision:row.bindingRevision,enterpriseRevision:settings.revision,legacySourceId:row.legacy_source_id}};
}
export function sameEnterpriseSelection(a:PlatformCapabilityConfig,b:PlatformCapabilityConfig) {
 return a.identity.sourceConfigId===b.identity.sourceConfigId&&a.identity.sourceRevision===b.identity.sourceRevision&&a.identity.bindingRevision===b.identity.bindingRevision&&a.identity.enterpriseRevision===b.identity.enterpriseRevision;
}
export async function requireEnterpriseCapability(workspaceId:string,capability:AiCapability) {
 const config=await getEnterpriseCapabilityConfig(workspaceId,capability);
 if(!config)throw new HttpError(409,'ENTERPRISE_AI_NOT_CONFIGURED','请联系企业管理员启用企业 AI 并为此用途分配有效配置');
 return config;
}
/** Historical credentials are available only while the same enterprise and source remain authorized. */
export async function historicalEnterpriseConfig(workspaceId:string,id:string,revision:number):Promise<PlatformCapabilityConfig> {
 const sql=`SELECT c.name,v.model,v.secret,v.legacy_source_id AS "legacySourceId",v.created_at AS "updatedAt"
 FROM workspaces w JOIN organizations o ON o.id=w.organization_id JOIN enterprise_ai_settings s ON s.organization_id=o.id
 JOIN enterprise_ai_configs c ON c.organization_id=o.id JOIN enterprise_ai_config_versions v ON v.config_id=c.id
 WHERE w.id=$1 AND c.id=$2 AND v.revision=$3 AND o.status='active' AND s.enabled AND c.enabled AND c.deleted_at IS NULL`;
 const row=(await query(sql,[workspaceId,id,revision]))?.rows[0];
 if(!row?.secret)throw new HttpError(409,'AI_CONFIG_REVOKED','原任务配置已停用或撤销，不能查询上游任务');
 return {baseUrl:ENTERPRISE_AI_ORIGIN,apiKey:decryptSecret(row.secret),model:row.model,voice:'',identity:{sourceConfigId:id,sourceName:row.name,sourceRevision:revision,configUpdatedAt:row.updatedAt,legacySourceId:row.legacySourceId}};
}
