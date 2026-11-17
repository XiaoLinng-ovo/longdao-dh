import { createHash } from 'node:crypto';
import { query } from '../postgres.js';
import { OpenAiCompatibleProvider, type OpenAiCompatibleConfig } from './openai-compatible.js';
import type { AiProvider } from './types.js';
import { getPlatformCapabilityConfig, type AiCapability } from './platform-config.js';

type AiModelConfigRow = {
  id: string;
  baseUrl: string;
  apiKey: string | null;
  model: string | null;
  name: string;
  isDefault: boolean;
};

export type ConfiguredAiProvider = {
  provider: AiProvider;
  model: string;
  configName: string;
  cacheFingerprint: string;
};

function configuredProvider(config: OpenAiCompatibleConfig, configName: string): ConfiguredAiProvider {
  const cacheFingerprint = createHash('sha256').update(JSON.stringify([config.baseUrl, config.apiKey, config.model, configName])).digest('hex');
  return { provider: new OpenAiCompatibleProvider(config), model: config.model, configName, cacheFingerprint };
}

/**
 * 读取工作区当前生效的 OpenAI 兼容模型配置（默认配置优先）。
 *
 * 语音网关也复用 ai_model_configs 保存连接信息，但它只实现
 * /v1/audio/*，不能处理画面分析所需的 /v1/chat/completions。
 * 已在裂变音频设置中选中的连接必须从通用聊天模型候选中排除，
 * 否则“最近更新”的本地语音连接会错误地抢到画面分析任务。
 * 只有同时具备 baseUrl、apiKey、model 时才返回，否则回退到 mock/规则实现。
 */
export async function getConfiguredAiProvider(workspaceId: string, capability?: AiCapability): Promise<ConfiguredAiProvider | null> {
  const dedicated = capability ? await getPlatformCapabilityConfig(capability) : null;
  if (dedicated) return configuredProvider(dedicated, `平台专用模型/${capability}`);
  const platform = await query<AiModelConfigRow>(
    `SELECT 'platform' AS id, '平台统一模型' AS name, base_url AS "baseUrl", api_key AS "apiKey", model,
            true AS "isDefault"
       FROM platform_ai_config
      WHERE id=true AND enabled=true AND base_url<>'' AND api_key IS NOT NULL AND model<>''`,
  );
  const platformRow = platform?.rows[0];
  if (platformRow?.baseUrl && platformRow.apiKey && platformRow.model) {
    return configuredProvider({ baseUrl: platformRow.baseUrl, apiKey: platformRow.apiKey, model: platformRow.model }, platformRow.name);
  }
  const result = await query<AiModelConfigRow>(
    `SELECT id, name, base_url AS "baseUrl", api_key AS "apiKey", model,
            is_default AS "isDefault"
       FROM ai_model_configs
      WHERE workspace_id = $1
        AND enabled = true
        AND deleted_at IS NULL
        AND id::text <> COALESCE((
          SELECT values->'providers'->'fission_audio'->'publicConfig'->>'configId'
            FROM workspace_settings
           WHERE workspace_id = $1
             AND section = 'api-credentials'
        ), '')
      ORDER BY is_default DESC, updated_at DESC, created_at DESC
      LIMIT 20`,
    [workspaceId],
  );

  const row = (result?.rows ?? []).find((candidate) => candidate.baseUrl && candidate.apiKey && candidate.model);
  if (!row?.baseUrl || !row.apiKey || !row.model) return null;

  return configuredProvider({
    baseUrl: row.baseUrl,
    apiKey: row.apiKey,
    model: row.model,
  }, row.name);
}
