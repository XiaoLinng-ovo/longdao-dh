import type { PoolClient } from 'pg';
import { query } from '../postgres.js';
import { HttpError } from '../http.js';

export const aiCapabilities = ['storyboard', 'video_analysis', 'video_generation', 'transcription', 'speech', 'transcript_proofread', 'reference_image_edit'] as const;
export type AiCapability = typeof aiCapabilities[number];
export type AiSourceIdentity = { sourceConfigId: string | null; sourceName: string | null; sourceRevision: number | null; configUpdatedAt: Date; bindingRevision?: number; enterpriseRevision?: number; legacySourceId?: string | null };
export type PlatformCapabilityConfig = { baseUrl: string; apiKey: string; model: string; voice: string; identity: AiSourceIdentity };
export type CapabilityRow = AiSourceIdentity & {
  capability: AiCapability; baseUrl: string | null; apiKey: string | null; model: string | null;
  enabled: boolean; voice: string; sourceEnabled: boolean | null;
};

export function validAiBaseUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

export async function readPlatformDefaultConfig() {
  const result = await query<{ baseUrl: string; apiKey: string | null; model: string | null; enabled: boolean }>(
    'SELECT base_url AS "baseUrl", api_key AS "apiKey", model, enabled FROM platform_ai_config WHERE id=true',
  );
  if (!result) throw new HttpError(503, 'PLATFORM_AI_DATABASE_REQUIRED', '平台模型配置需要 PostgreSQL，请检查数据库连接');
  return result.rows[0] ?? { baseUrl: '', apiKey: null, model: null, enabled: false };
}

export async function readPlatformCapabilities(capability?: AiCapability, client?: PoolClient) {
  const sql = `SELECT p.capability, p.enabled, p.voice, p.source_config_id AS "sourceConfigId",
    c.name AS "sourceName", c.config_revision AS "sourceRevision",
    GREATEST(p.updated_at, c.updated_at) AS "configUpdatedAt", c.enabled AND c.deleted_at IS NULL AS "sourceEnabled",
    CASE WHEN p.source_config_id IS NULL THEN p.base_url ELSE c.base_url END AS "baseUrl",
    CASE WHEN p.source_config_id IS NULL THEN p.api_key ELSE c.api_key END AS "apiKey",
    CASE WHEN p.source_config_id IS NULL THEN p.model ELSE c.model END AS model
    FROM platform_ai_capabilities p LEFT JOIN ai_model_configs c ON c.id=p.source_config_id
    WHERE ($1::text IS NULL OR p.capability=$1) AND p.capability=ANY($2::text[])`;
  const result = client ? await client.query<CapabilityRow>(sql, [capability ?? null, aiCapabilities]) : await query<CapabilityRow>(sql, [capability ?? null, aiCapabilities]);
  if (!result) throw new HttpError(503, 'PLATFORM_AI_DATABASE_REQUIRED', '平台模型配置需要 PostgreSQL，请检查数据库连接');
  return result.rows;
}

export function capabilitySourceStatus(row: CapabilityRow) {
  if (row.sourceConfigId && !row.sourceEnabled) return 'unavailable';
  if (!row.baseUrl || !validAiBaseUrl(row.baseUrl) || !row.apiKey?.trim() || !row.model?.trim()) return 'incomplete';
  return row.sourceConfigId ? 'bound' : 'legacy';
}

export class PlatformAiConfigurationError extends HttpError {
  constructor(message: string) { super(409, 'PLATFORM_AI_SOURCE_UNAVAILABLE', message); }
}

/** Only administrators write these connections; credentials never enter task payloads. */
export async function getPlatformCapabilityConfig(capability: AiCapability): Promise<PlatformCapabilityConfig | null> {
  const [row] = await readPlatformCapabilities(capability);
  if (!row?.enabled) return null;
  const status = capabilitySourceStatus(row);
  if (status === 'unavailable' || status === 'incomplete') throw new PlatformAiConfigurationError(`平台 ${capability} 的模型连接已停用、删除或配置不完整，请联系管理员`);
  const { sourceConfigId, sourceName, sourceRevision, configUpdatedAt } = row;
  return { baseUrl: row.baseUrl!.trim(), apiKey: row.apiKey!.trim(), model: row.model!.trim(), voice: row.voice,
    identity: { sourceConfigId, sourceName, sourceRevision, configUpdatedAt } };
}

export function taskCapability(taskType: string): AiCapability | undefined {
  if (taskType === 'frame-analysis') return 'video_analysis';
  if (['storyboard', 'product-video', 'batch-fission'].includes(taskType)) return 'storyboard';
  return undefined;
}
