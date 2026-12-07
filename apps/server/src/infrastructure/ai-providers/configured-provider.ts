import { createHash } from 'node:crypto';
import { OpenAiCompatibleProvider } from './openai-compatible.js';
import type { AiProvider } from './types.js';
import type { AiCapability } from './platform-config.js';
import { requireEnterpriseCapability, sameEnterpriseSelection } from './enterprise-config.js';
import { requireReferenceVideoPolicy } from '../../modules/reference-video-settings.js';
import { dispatchFissionChat } from '../../modules/fission-chat-spend-dispatch.js';
import { HttpError } from '../http.js';
import { connectionOutputMode } from '../structured-output.js';

export type ConfiguredAiProvider = { provider: AiProvider; model: string; configName: string; cacheFingerprint: string };

export async function getConfiguredAiProvider(workspaceId: string, capability: AiCapability = 'storyboard', beforeRequest?: () => Promise<void>,videoPolicy?:unknown): Promise<ConfiguredAiProvider | null> {
  const config=await requireEnterpriseCapability(workspaceId,capability);
  const structuredOutputMode=connectionOutputMode(config.baseUrl,config.model);
  const nativeVideoPolicy=videoPolicy!==undefined?await requireReferenceVideoPolicy(workspaceId,videoPolicy,config):undefined;
  if(nativeVideoPolicy&&capability!=='video_analysis')throw new Error('原生视频语义仅适用于已授权的视频分析用途');
  const fingerprintData:unknown[]=[workspaceId,config.identity.sourceRevision,config.baseUrl,config.apiKey,config.model];
  if(structuredOutputMode!=='text')fingerprintData.push({structuredOutputMode});
  if(nativeVideoPolicy)fingerprintData.push(nativeVideoPolicy);
  const cacheFingerprint=createHash('sha256').update(JSON.stringify(fingerprintData)).digest('hex');
  const base=new OpenAiCompatibleProvider({...config,structuredOutputMode});
  const provider:AiProvider={name:base.name,capabilities:base.capabilities,generate:async input=>{
    if(input.workspaceId!==workspaceId)throw new HttpError(409,'AI_REQUEST_WORKSPACE_CHANGED');
    return dispatchFissionChat(input,config,capability,async controls=>new OpenAiCompatibleProvider({...config,nativeVideoPolicy,structuredOutputMode,
      maxRetries:controls.enforced||controls.disableRetries?0:undefined,beforeRequest:async()=>{
        await beforeRequest?.();
        const current=await requireEnterpriseCapability(workspaceId,capability);
        if(!sameEnterpriseSelection(current,config)) throw new Error('企业 AI 配置已变更，请重新确认任务');
        if(nativeVideoPolicy)await requireReferenceVideoPolicy(workspaceId,nativeVideoPolicy,current);
        await controls.beforeDispatch();
      }}).generate(input));
  }};
  return {provider,model:config.model,configName:config.identity.sourceName??`企业模型/${capability}`,cacheFingerprint};
}
