import type { AiProvider, AiGenerateInput, AiGenerateResult } from './types.js';
import { describeAiNetworkFailure } from './network-failure.js';
import { RequestTimeoutError } from '../request-deadline.js';
import { withChatRequestDeadline } from './chat-transport.js';
import { analysisRequestPolicy } from './analysis-policy.js';
import type { AiSourceIdentity } from './platform-config.js';
import { observeChatUsage, safeChatRequestId } from './chat-usage-observation.js';
import { validateReferenceVideoPolicy, type ReferenceVideoPolicy } from '../reference-video-policy.js';
import { validateReferenceVideoClip } from '../reference-video-media.js';
import { HttpError } from '../http.js';
import { decodeStructuredOutput, validateOutput, type OutputContract, type StructuredOutputMode } from '../structured-output.js';

export type OpenAiCompatibleConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  maxRetries?: number;
  beforeRequest?: () => Promise<void>;
  identity?: AiSourceIdentity;
  nativeVideoPolicy?: ReferenceVideoPolicy;
  structuredOutputMode?: StructuredOutputMode;
  // Set only for connections whose active model and mode support custom sampling.
  supportsTemperature?: boolean;
  temperature?: number;
};

type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } }
  | {type:'video_url';video_url:{url:string};fps:2};
type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string | ContentPart[] };

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function chatCompletionsEndpoint(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  return /\/v1$/.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

function safeEndpoint(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.replace(/[?#].*$/, '');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function buildMessages(input: AiGenerateInput,config:OpenAiCompatibleConfig): ChatMessage[] {
  const parameters = isRecord(input.parameters) ? input.parameters : {};
  const frames = Array.isArray(parameters.visualFrames) ? parameters.visualFrames : [];
  let clip;
  if(parameters.videoSemanticClip!==undefined) {
    const policy=validateReferenceVideoPolicy(config.nativeVideoPolicy);
    const requestPolicy=validateReferenceVideoPolicy(parameters.referenceVideoSemanticPolicy);
    if(input.taskType!=='frame-analysis'||parameters.referenceNativeVideoVersion!==1||parameters.referenceModelRequestJournalVersion!==1
      ||Object.keys(policy).some(key=>policy[key as keyof ReferenceVideoPolicy]!==requestPolicy[key as keyof ReferenceVideoPolicy])
      ||policy.workspaceId!==input.workspaceId||policy.sourceConfigId!==config.identity?.sourceConfigId
      ||policy.sourceRevision!==config.identity?.sourceRevision||policy.bindingRevision!==config.identity?.bindingRevision
      ||policy.enterpriseRevision!==config.identity?.enterpriseRevision||frames.length>9)
      throw new HttpError(409,'REFERENCE_VIDEO_INPUT_NOT_AUTHORIZED');
    clip=validateReferenceVideoClip(parameters.videoSemanticClip,policy);
  }
  if (Array.isArray(parameters.messages) && frames.length === 0 && !clip) {
    const messages = parameters.messages
      .map((item): ChatMessage | null => {
        if (!isRecord(item)) return null;
        const role = item.role === 'assistant' || item.role === 'user' || item.role === 'system' ? item.role : 'user';
        return { role, content: asString(item.content) };
      })
      .filter((item): item is ChatMessage => item !== null && typeof item.content === 'string' && item.content.trim().length > 0);
    if (messages.length > 0) return messages;
  }

  const system = typeof parameters.systemPrompt === 'string' && parameters.systemPrompt.trim()
    ? parameters.systemPrompt.trim()
    : '你是智能带货平台的 AI 助手，请根据输入生成专业、可用的内容。';

  const user = typeof parameters.userPrompt === 'string' && parameters.userPrompt.trim()
    ? parameters.userPrompt.trim()
    : asString(input.inputReferences);

  const content: ContentPart[] = [{ type: 'text', text: user }];
  if(clip) {
    const {dataUrl:_dataUrl,...descriptor}=clip;
    content.push({type:'text',text:JSON.stringify({referenceVideoClip:descriptor,
      timeMapping:'视频内时间从0开始，原片绝对秒数=片段内秒数+startSeconds。代理8fps、供应商请求2fps，可能重复保持源帧，不证明独立逐帧观察；不得声称听到声音。'})});
    content.push({type:'video_url',video_url:{url:clip.dataUrl},fps:2});
  }
  const outputReview=parameters.outputReviewFramesVersion===1;
  if(outputReview&&(frames.length>13||frames.filter(frame=>isRecord(frame)&&frame.kind==='output').length>9||frames.filter(frame=>isRecord(frame)&&frame.kind==='product').length>4))throw new Error('成片复核图片超过当前分组预算');
  for (const frame of frames.slice(0, outputReview?13:frames.some(frame => isRecord(frame) && frame.kind === 'product') ? 4 : 16)) {
    if (!isRecord(frame) || typeof frame.dataUrl !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(frame.dataUrl)) continue;
    content.push({ type: 'text', text: frame.kind === 'product' ? '真实商品参考图（不是参考视频画面），请保持外观一致' : frame.kind === 'output' ? '候选成片采样帧 ' + String(frame.id) + '，镜头 ' + String(frame.shotIndex) + '，时间 ' + String(frame.timestampSeconds) + ' 秒（不是参考原片）' : `原视频关键帧，时间 ${frame.timestampSeconds} 秒` });
    content.push({ type: 'image_url', image_url: { url: frame.dataUrl, detail: 'auto' } });
  }
  return [
    { role: 'system', content: system },
    { role: 'user', content: content.length > 1 ? content : user },
  ];
}

/** 清理模型常见的 Markdown JSON 代码块，并提取其中的 JSON 对象。 */
export function extractStructuredContent(content: string): { parsed?: unknown; text: string } {
  const { parsed, text } = decodeStructuredOutput(content);
  return parsed === undefined ? { text } : { parsed, text };
}

function extractErrorMessage(json: Record<string, unknown>, fallback: string): string {
  const errorRecord = isRecord(json.error) ? json.error : {};
  return asString(errorRecord.message ?? json.message ?? fallback).slice(0, 500);
}

function shouldRetry(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

async function sleep(ms: number) {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly name = 'openai-compatible';
  readonly capabilities = {
    taskTypes: ['frame-analysis', 'storyboard', 'product-video', 'batch-fission'],
  };

  private readonly config: OpenAiCompatibleConfig;

  constructor(config: OpenAiCompatibleConfig) {
    this.config = config;
  }

  async generate(input: AiGenerateInput): Promise<AiGenerateResult> {
    const url = chatCompletionsEndpoint(this.config.baseUrl);
    const messages = buildMessages(input,this.config);
    const contract = input.parameters.outputContract as OutputContract | undefined;
    if (contract) {
      try { validateOutput(undefined, contract); }
      catch { return { status: 'failed', metadata: { errorCode: 'AI_OUTPUT_CONTRACT_INVALID', errorMessage: '服务端输出契约无效，未提交模型请求', outputStage: 'contract', dispatchState: 'not-dispatched' } }; }
    }
    const structured = input.parameters.structuredOutputVersion === 1 || contract !== undefined;
    const outputMode = this.config.structuredOutputMode ?? 'text';
    const responseFormat = input.parameters.expectJson && outputMode !== 'text'
      ? outputMode === 'json_schema' && contract
        ? { type: 'json_schema', json_schema: { name: contract.name, strict: true, schema: contract.schema } }
        : { type: 'json_object' }
      : undefined;
    const configuredTemperature = this.config.temperature;
    const temperature = this.config.supportsTemperature === true && typeof configuredTemperature === 'number'
      && Number.isFinite(configuredTemperature) && configuredTemperature >= 0 && configuredTemperature <= 2
      ? configuredTemperature : undefined;
    const policy = analysisRequestPolicy(input.taskType, input.parameters);
    const maxRetries = Math.max(0, Math.min(this.config.maxRetries ?? 2, policy?.maxRetries ?? 5));
    const timeoutMs = Math.max(5_000, Math.min(this.config.timeoutMs ?? policy?.timeoutMs ?? 120_000, policy?.timeoutMs ?? Infinity));

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      await this.config.beforeRequest?.();
      const startedAt = Date.now();
      let phase: 'request' | 'response' = 'request';
      let httpStatus: number | undefined;
      let headerDurationMs: number | undefined;
      let headerRequestId: string | undefined;
      try {
        const { response, text } = await withChatRequestDeadline(timeoutMs, async (signal, transport) => {
          const response = await fetch(url, {
            ...transport,
            method: 'POST',
            redirect: 'error',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${this.config.apiKey}`,
            },
            body: JSON.stringify({
              model: this.config.model,
              messages,
              ...(temperature === undefined ? {} : { temperature }),
              ...(responseFormat ? { response_format: responseFormat } : {}),
            }),
            signal,
          });
          phase = 'response';
          headerDurationMs = Date.now() - startedAt;
          httpStatus = response.status;
          headerRequestId = safeChatRequestId(response.headers.get('x-request-id') ?? response.headers.get('request-id'),this.config.apiKey);
          return { response, text: await response.text() };
        });
        let json: Record<string, unknown>;
        try {
          const parsed = JSON.parse(text) as unknown;
          json = isRecord(parsed) ? parsed : { raw: parsed };
        } catch {
          json = { raw: text };
        }
        const usageObservation=observeChatUsage(json.usage,'received',this.config.identity);
        const providerRequestId=safeChatRequestId(json.id,this.config.apiKey)??headerRequestId;

        if (!response.ok) {
          const message = extractErrorMessage(json, text).split(this.config.apiKey).join('[REDACTED]');
          const endpoint = safeEndpoint(url);
          const actionableMessage = response.status === 503
            ? `AI 模型“${this.config.model}”暂时不可用（HTTP 503），已尝试 ${attempt + 1} 次。请稍后重试，或联系企业管理员检查企业 AI 配置。`
            : response.status === 404
            ? `HTTP 404: ${message}（POST ${endpoint} 未找到，请检查 Base URL 是否为聊天接口，且不要选择仅支持语音的连接）`
            : `HTTP ${response.status}: ${message}`;
          if (attempt < maxRetries && shouldRetry(response.status)) {
            await sleep(Math.min(1_000 * 2 ** attempt, 8_000));
            continue;
          }
          return {
            status: 'failed',
            metadata: {
              provider: this.name,
              model: this.config.model,
              errorCode: shouldRetry(response.status) ? 'AI_PROVIDER_RETRYABLE_ERROR' : 'AI_PROVIDER_HTTP_ERROR',
              errorMessage: actionableMessage,
              phase, headerDurationMs, timeoutMs, attemptDurationMs: Date.now() - startedAt,
              httpStatus: response.status,
              endpoint,
              attempts: attempt + 1,
              usageObservation, upstreamRequestId:headerRequestId,
            },
            providerRequestId,
            rawResponse: { error: { message }, status: response.status },
          };
        }

        const choices = Array.isArray(json.choices) ? json.choices : [];
        const first = isRecord(choices[0]) ? choices[0] : {};
        const message = isRecord(first.message) ? first.message : {};
        const content = asString(message.content).trim();

        const responseFailure = typeof message.refusal === 'string' && message.refusal.trim() || first.finish_reason === 'content_filter'
          ? { code: 'AI_OUTPUT_REFUSED', message: '模型拒绝了本次输出，未自动重发' }
          : first.finish_reason === 'length' ? { code: 'AI_OUTPUT_TRUNCATED', message: '模型输出被截断，已保留响应，未将残缺JSON作为成稿' } : undefined;
        if (responseFailure) return {
          status: 'failed', providerRequestId, rawResponse: json, outputReferences: { text: content },
          metadata: { errorCode: responseFailure.code, errorMessage: responseFailure.message, provider: this.name, model: this.config.model,
            attempts: attempt + 1, usageObservation, outputStage: 'response', responseComplete: responseFailure.code !== 'AI_OUTPUT_TRUNCATED' },
        };

        if (!content) {
          if (attempt < maxRetries) {
            await sleep(Math.min(1_000 * 2 ** attempt, 8_000));
            continue;
          }
          return {
            status: 'failed',
            metadata: {
              provider: this.name,
              model: this.config.model,
              errorCode: 'AI_PROVIDER_EMPTY_CONTENT',
              errorMessage: 'OpenAI-compatible provider returned empty content',
              phase, httpStatus, headerDurationMs, timeoutMs, attemptDurationMs: Date.now() - startedAt,
              attempts: attempt + 1,
              usageObservation, upstreamRequestId:headerRequestId,
            },
            providerRequestId,
            rawResponse: json,
          };
        }

        const decoded = decodeStructuredOutput(content);
        const issues = contract && decoded.parsed !== undefined ? validateOutput(decoded.parsed, contract) : [];
        if (structured && (decoded.parsed === undefined || issues.length)) return {
          status: 'failed', providerRequestId, rawResponse: json,
          outputReferences: { text: content, ...(decoded.parsed === undefined ? {} : { structured: decoded.parsed }) },
          metadata: { provider: this.name, model: this.config.model, attempts: attempt + 1, usageObservation,
            errorCode: decoded.parsed === undefined ? 'AI_OUTPUT_JSON_INVALID' : 'AI_OUTPUT_SCHEMA_INVALID',
            errorMessage: decoded.parsed === undefined ? '模型未返回无歧义的合法JSON，已保留原始响应' : '模型输出不符合结构契约，已保留原始响应',
            outputStage: decoded.parsed === undefined ? 'parse' : 'schema', outputIssues: issues,
            outputContract: contract ? { name: contract.name, version: contract.version } : undefined, normalization: decoded.normalization },
        };
        const outputReferences: Record<string, unknown> = {
          text: content,
          content,
          structured: decoded.parsed ?? null,
        };

        if (isRecord(decoded.parsed)) {
          for (const [key, value] of Object.entries(decoded.parsed)) {
            if (!(key in outputReferences)) outputReferences[key] = value;
          }
        }

        return {
          status: 'succeeded',
          outputReferences,
          metadata: {
            provider: this.name,
            model: this.config.model,
            attempts: attempt + 1,
            structured: Boolean(decoded.parsed),
            ...(structured ? { outputStage: 'schema', outputContract: contract ? { name: contract.name, version: contract.version } : undefined,
              normalization: decoded.normalization, structuredOutputMode: outputMode } : {}),
            contentLength: content.length,
            durationMs: Date.now() - startedAt,
            headerDurationMs, timeoutMs,
            usageObservation, upstreamRequestId:headerRequestId,
          },
          providerRequestId,
          rawResponse: json,
        };
      } catch (error) {
        const timedOut = error instanceof RequestTimeoutError;
        const failure = describeAiNetworkFailure(error, url, { timedOut, timeoutMs, phase });
        if (attempt < maxRetries && failure.retryable) {
          await sleep(Math.min(1_000 * 2 ** attempt, 8_000));
          continue;
        }
        return {
          status: 'failed',
          metadata: {
            provider: this.name,
            model: this.config.model,
            errorCode: timedOut ? 'AI_PROVIDER_TIMEOUT' : 'AI_PROVIDER_NETWORK_ERROR',
            errorMessage: timedOut && (input.parameters.productionDraftVersion === 1 || input.parameters.creativeRequestJournalVersion === 1)
              ? `脚本模型 ${this.config.model} 在 ${timeoutMs / 1000} 秒内未返回完整结果；上游执行结果未知，未自动重复提交。请核对网关请求记录后再决定是否重试。`
              : failure.message,
            gateway: failure.gateway,
            networkCode: failure.networkCode,
            phase: failure.phase,
            httpStatus,
            attemptDurationMs: Date.now() - startedAt,
            headerDurationMs, timeoutMs,
            attempts: attempt + 1,
            usageObservation:observeChatUsage(undefined,httpStatus===undefined?'not-received':'headers-only',this.config.identity),
            upstreamRequestId:headerRequestId,
          },
          providerRequestId:headerRequestId,
        };
      }
    }

    return {
      status: 'failed',
      metadata: {
        provider: this.name,
        model: this.config.model,
        errorCode: 'AI_PROVIDER_UNAVAILABLE',
        errorMessage: 'OpenAI-compatible provider failed',
      },
    };
  }
}
