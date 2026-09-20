import { query } from '../postgres.js';
import { OpenAiCompatibleProvider } from './openai-compatible.js';
import type { AiProvider } from './types.js';

type AiModelConfigRow = {
  baseUrl: string;
  apiKey: string | null;
  model: string | null;
  name: string;
};

export type ConfiguredAiProvider = {
  provider: AiProvider;
  model: string;
  configName: string;
};

/**
 * 读取工作区当前生效的 OpenAI 兼容模型配置（默认配置优先）。
 * 只有同时具备 baseUrl、apiKey、model 时才返回，否则回退到 mock/规则实现。
 */
export async function getConfiguredAiProvider(workspaceId: string): Promise<ConfiguredAiProvider | null> {
  const result = await query<AiModelConfigRow>(
    `SELECT name, base_url AS "baseUrl", api_key AS "apiKey", model
       FROM ai_model_configs
      WHERE workspace_id = $1
        AND enabled = true
        AND deleted_at IS NULL
      ORDER BY is_default DESC, updated_at DESC, created_at DESC
      LIMIT 1`,
    [workspaceId],
  );

  const row = result?.rows[0];
  if (!row?.baseUrl || !row?.apiKey || !row?.model) return null;

  const provider = new OpenAiCompatibleProvider({
    baseUrl: row.baseUrl,
    apiKey: row.apiKey,
    model: row.model,
  });

  return { provider, model: row.model, configName: row.name };
}
