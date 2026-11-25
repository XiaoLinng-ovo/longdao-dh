import { createHash } from 'node:crypto';
import { OpenAiCompatibleProvider } from './openai-compatible.js';
import type { AiProvider } from './types.js';
import type { AiCapability } from './platform-config.js';
import { requireEnterpriseCapability, sameEnterpriseSelection } from './enterprise-config.js';

export type ConfiguredAiProvider = { provider: AiProvider; model: string; configName: string; cacheFingerprint: string };

export async function getConfiguredAiProvider(workspaceId: string, capability: AiCapability = 'storyboard', beforeRequest?: () => Promise<void>): Promise<ConfiguredAiProvider | null> {
  const config=await requireEnterpriseCapability(workspaceId,capability);
  const cacheFingerprint=createHash('sha256').update(JSON.stringify([workspaceId,config.identity.sourceRevision,config.baseUrl,config.apiKey,config.model])).digest('hex');
  return {provider:new OpenAiCompatibleProvider({...config,beforeRequest:async()=>{
    await beforeRequest?.();
    const current=await requireEnterpriseCapability(workspaceId,capability);
    if(!sameEnterpriseSelection(current,config)) throw new Error('企业 AI 配置已变更，请重新确认任务');
  }}),model:config.model,configName:config.identity.sourceName??`企业模型/${capability}`,cacheFingerprint};
}
