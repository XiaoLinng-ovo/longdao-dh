import type { AiProvider, AiGenerateInput, AiGenerateResult } from './types.js';

export type OpenAiCompatibleConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  maxRetries?: number;
};

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function chatCompletionsEndpoint(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  return /\/v1$/.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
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

function buildMessages(input: AiGenerateInput): ChatMessage[] {
  const parameters = isRecord(input.parameters) ? input.parameters : {};
  if (Array.isArray(parameters.messages)) {
    const messages = parameters.messages
      .map((item) => {
        if (!isRecord(item)) return null;
        const role = item.role === 'assistant' || item.role === 'user' || item.role === 'system' ? item.role : 'user';
        return { role, content: asString(item.content) };
      })
      .filter((item): item is ChatMessage => item !== null && item.content.trim().length > 0);
    if (messages.length > 0) return messages;
  }

  const system = typeof parameters.systemPrompt === 'string' && parameters.systemPrompt.trim()
    ? parameters.systemPrompt.trim()
    : '你是智能带货平台的 AI 助手，请根据输入生成专业、可用的内容。';

  const user = typeof parameters.userPrompt === 'string' && parameters.userPrompt.trim()
    ? parameters.userPrompt.trim()
    : asString(input.inputReferences);

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/** 清理模型常见的 Markdown JSON 代码块，并提取其中的 JSON 对象。 */
export function extractStructuredContent(content: string): { parsed?: unknown; text: string } {
  const text = content.trim();
  if (!text) return { text: '' };

  const withoutFence = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  const candidates = [withoutFence];
  const objectStart = withoutFence.indexOf('{');
  const objectEnd = withoutFence.lastIndexOf('}');
  if (objectStart >= 0 && objectEnd > objectStart) {
    candidates.push(withoutFence.slice(objectStart, objectEnd + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') return { parsed, text };
    } catch {
      // Try the next candidate.
    }
  }

  return { text };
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
    const messages = buildMessages(input);
    const maxRetries = Math.max(0, Math.min(this.config.maxRetries ?? 2, 5));
    const timeoutMs = Math.max(5_000, this.config.timeoutMs ?? 120_000);
    let lastError: { code: string; message: string; httpStatus?: number; rawResponse?: unknown } | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.apiKey}`,
          },
          body: JSON.stringify({
            model: this.config.model,
            messages,
            temperature: 0.7,
          }),
          signal: controller.signal,
        });

        const text = await response.text();
        let json: Record<string, unknown>;
        try {
          const parsed = JSON.parse(text) as unknown;
          json = isRecord(parsed) ? parsed : { raw: parsed };
        } catch {
          json = { raw: text };
        }

        if (!response.ok) {
          const message = extractErrorMessage(json, text);
          lastError = {
            code: shouldRetry(response.status) ? 'AI_PROVIDER_RETRYABLE_ERROR' : 'AI_PROVIDER_HTTP_ERROR',
            message: `HTTP ${response.status}: ${message}`,
            httpStatus: response.status,
            rawResponse: json,
          };
          if (attempt < maxRetries && shouldRetry(response.status)) {
            await sleep(Math.min(1_000 * 2 ** attempt, 8_000));
            continue;
          }
          return {
            status: 'failed',
            metadata: {
              provider: this.name,
              model: this.config.model,
              errorCode: lastError.code,
              errorMessage: lastError.message,
              httpStatus: response.status,
              attempts: attempt + 1,
            },
            rawResponse: json,
          };
        }

        const choices = Array.isArray(json.choices) ? json.choices : [];
        const first = isRecord(choices[0]) ? choices[0] : {};
        const message = isRecord(first.message) ? first.message : {};
        const content = asString(message.content).trim();

        if (!content) {
          lastError = {
            code: 'AI_PROVIDER_EMPTY_CONTENT',
            message: 'OpenAI-compatible provider returned empty content',
            rawResponse: json,
          };
          if (attempt < maxRetries) {
            await sleep(Math.min(1_000 * 2 ** attempt, 8_000));
            continue;
          }
          return {
            status: 'failed',
            metadata: {
              provider: this.name,
              model: this.config.model,
              errorCode: lastError.code,
              errorMessage: lastError.message,
              attempts: attempt + 1,
            },
            rawResponse: json,
          };
        }

        const structured = extractStructuredContent(content);
        const usage = isRecord(json.usage) ? json.usage : {};
        const totalTokens = typeof usage.total_tokens === 'number' ? usage.total_tokens : 0;
        const outputReferences: Record<string, unknown> = {
          text: content,
          content,
          structured: structured.parsed ?? null,
        };

        if (isRecord(structured.parsed)) {
          for (const [key, value] of Object.entries(structured.parsed)) {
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
            structured: Boolean(structured.parsed),
            contentLength: content.length,
          },
          providerRequestId: typeof json.id === 'string' ? json.id : undefined,
          costAmountNumber: totalTokens > 0 ? Number(((totalTokens / 1000) * 0.002).toFixed(6)) : 0,
          costCurrency: 'CNY',
          rawResponse: json,
        };
      } catch (error) {
        const aborted = error instanceof Error && error.name === 'AbortError';
        const message = aborted
          ? `OpenAI-compatible request timed out after ${timeoutMs}ms`
          : error instanceof Error
            ? error.message
            : String(error);
        lastError = {
          code: aborted ? 'AI_PROVIDER_TIMEOUT' : 'AI_PROVIDER_NETWORK_ERROR',
          message,
        };
        if (attempt < maxRetries) {
          await sleep(Math.min(1_000 * 2 ** attempt, 8_000));
          continue;
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    return {
      status: 'failed',
      metadata: {
        provider: this.name,
        model: this.config.model,
        errorCode: lastError?.code ?? 'AI_PROVIDER_UNAVAILABLE',
        errorMessage: lastError?.message ?? 'OpenAI-compatible provider failed',
        attempts: maxRetries + 1,
      },
      rawResponse: lastError?.rawResponse,
    };
  }
}
