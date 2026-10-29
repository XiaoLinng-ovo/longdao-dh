import { query } from '../postgres.js';

export const aiCapabilities = ['storyboard', 'video_analysis', 'video_generation', 'transcription', 'speech', 'transcript_proofread'] as const;
export type AiCapability = typeof aiCapabilities[number];
export type PlatformCapabilityConfig = { baseUrl: string; apiKey: string; model: string; voice: string };

/** Only administrators write these connections; credentials never enter task payloads. */
export async function getPlatformCapabilityConfig(capability: AiCapability): Promise<PlatformCapabilityConfig | null> {
  const result = await query<PlatformCapabilityConfig>(`SELECT base_url AS "baseUrl", api_key AS "apiKey", model, voice
    FROM platform_ai_capabilities WHERE capability=$1 AND enabled=true`, [capability]);
  const row = result?.rows[0];
  if (!row) return null;
  if (!row.baseUrl || !row.apiKey || !row.model) throw new Error(`平台 ${capability} 模型配置不完整，请联系管理员`);
  return row;
}

export function taskCapability(taskType: string): AiCapability | undefined {
  if (taskType === 'frame-analysis') return 'video_analysis';
  if (['storyboard', 'product-video', 'batch-fission'].includes(taskType)) return 'storyboard';
  return undefined;
}
