import { query } from '../postgres.js';
import { getWorkspaceSetting } from '../../modules/settings/service.js';
import { getPlatformCapabilityConfig } from './platform-config.js';
import { RequestTimeoutError, withRequestDeadline } from '../request-deadline.js';

export type TranscriptSegment = { start: number; end: number; text: string };
export type SpeechSettings = { configId: string; transcriptionModel: string; speechModel: string; voice: string };
export type SpeechConfig = SpeechSettings & { baseUrl: string; apiKey: string };
export const defaultSpeechSettings: SpeechSettings = { configId: '', transcriptionModel: 'faster-whisper-large-v3-turbo', speechModel: 'kokoro-zh', voice: 'zf_001' };

export async function speechSettings(workspaceId: string): Promise<SpeechSettings> {
  const settings = await getWorkspaceSetting(workspaceId, 'api-credentials');
  const value = settings.providers.fission_audio?.publicConfig ?? {};
  return Object.fromEntries(Object.entries(defaultSpeechSettings).map(([key, fallback]) => [key, typeof value[key] === 'string' ? value[key] : fallback])) as SpeechSettings;
}

export async function speechConfig(workspaceId: string, capability: 'transcription' | 'speech' = 'transcription'): Promise<SpeechConfig> {
  const settings = await speechSettings(workspaceId);
  const platform = await getPlatformCapabilityConfig(capability);
  if (platform) return { ...settings, baseUrl: platform.baseUrl, apiKey: platform.apiKey, configId: `platform:${capability}`,
    ...(capability === 'transcription' ? { transcriptionModel: platform.model } : { speechModel: platform.model, voice: platform.voice }) };
  const result = await query<{ baseUrl: string; apiKey: string }>(`SELECT base_url AS "baseUrl",api_key AS "apiKey" FROM ai_model_configs
    WHERE workspace_id=$1 AND enabled=true AND deleted_at IS NULL AND ($2='' OR id::text=$2)
    ORDER BY is_default DESC,updated_at DESC LIMIT 1`, [workspaceId, settings.configId]);
  const row = result?.rows[0];
  if (!row?.baseUrl || !row.apiKey) throw Object.assign(new Error('请先配置可用的语音接口连接（复用模型配置的 Base URL 和密钥）'), { code: 'SPEECH_NOT_CONFIGURED' });
  return { ...settings, ...row };
}

function endpoint(config: SpeechConfig, path: string) {
  const base = config.baseUrl.trim().replace(/\/+$/, '');
  const route = path.startsWith('video/') ? path : `audio/${path}`;
  return `${base}${base.endsWith('/v1') ? '' : '/v1'}/${route}`;
}

async function speechRequest(config: SpeechConfig, path: string, body: FormData | string, timeoutMs = 120_000, signal?: AbortSignal) {
  const operation = path === 'transcriptions' ? '口播转写' : path === 'video/subtitles' ? '字幕识别' : '新配音';
  let response: Response;
  try {
    response = await fetch(endpoint(config, path), { method: 'POST', headers: { Authorization: `Bearer ${config.apiKey}`,
      ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}) }, body, signal: signal ?? AbortSignal.timeout(timeoutMs) });
  } catch { throw Object.assign(new Error('语音接口连接失败或超时，请检查语音服务配置'), { code: 'SPEECH_CONNECTION_FAILED' }); }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 429) throw Object.assign(new Error('本地语音服务正在处理其他任务，请稍后重试'), { code: 'SPEECH_BUSY' });
    if (response.status === 422) throw Object.assign(new Error(path === 'transcriptions' ? '音频无法转写：请确认原片包含清晰口播、文件完整且不超过 10 分钟' : path === 'video/subtitles' ? '字幕无法识别，请检查视频画面和文件完整性' : '配音内容无法生成，请缩短文案并检查中文音色'), { code: 'SPEECH_INPUT_INVALID' });
    throw Object.assign(new Error(`${operation}接口返回 HTTP ${response.status}；请确认该连接支持对应能力。聊天模型可用不代表语音或字幕接口可用`), { code: 'SPEECH_API_UNAVAILABLE' });
  }
  return response;
}

export function validateTranscript(value: unknown, duration: number): { text: string; segments: TranscriptSegment[] } {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('原视频时长无效');
  const raw = value as { segments?: unknown[] };
  if (!raw || !Array.isArray(raw.segments) || !raw.segments.length || raw.segments.length > 500) throw new Error('转写接口未返回分段时间戳，请使用支持 verbose_json 的转写模型');
  let previousEnd = 0;
  const segments = raw.segments.map(item => {
    const s = item as TranscriptSegment;
    if (!s || !Number.isFinite(s.start) || !Number.isFinite(s.end) || s.start < 0 || s.start >= duration || s.end <= s.start || s.start < previousEnd - 0.1 || s.end > duration + 0.25 || typeof s.text !== 'string' || !s.text.trim()) throw new Error('口播时间戳无效或超出原视频范围');
    previousEnd = s.end;
    return { start: s.start, end: Math.min(s.end, duration), text: s.text.trim().slice(0, 2000) };
  });
  return { text: segments.map(s => s.text).join(' '), segments };
}

async function speechBody(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) throw new Error('语音接口返回空内容');
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > maxBytes) throw new Error('语音接口响应超过大小限制');
      chunks.push(item.value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks);
}

export async function transcribeSpeech(config: SpeechConfig, audio: Buffer, duration: number, timeoutMs = 15 * 60_000) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/mpeg' }), 'source.mp3');
  form.append('model', config.transcriptionModel); form.append('response_format', 'verbose_json'); form.append('timestamp_granularities[]', 'segment');
  try {
    return await withRequestDeadline(timeoutMs, async signal => {
      const response = await speechRequest(config, 'transcriptions', form, timeoutMs, signal);
      let data: unknown;
      try { data = JSON.parse((await speechBody(response, 2 * 1024 * 1024)).toString('utf8')); }
      catch { throw new Error('转写接口未返回有效的 JSON 或响应过大'); }
      return { ...validateTranscript(data, duration), model: config.transcriptionModel };
    });
  } catch (error) {
    if (error instanceof RequestTimeoutError) throw Object.assign(new Error(`口播识别超过 ${Math.ceil(timeoutMs / 1000)} 秒仍未返回，请检查语音服务负载或更换清晰的参考视频`), { code: 'SPEECH_TIMEOUT' });
    throw error;
  }
}

export type SubtitleSegment = { start: number; end: number; text: string; confidence: number };

export async function extractBurnedSubtitles(config: SpeechConfig, video: Buffer, sampleInterval: number, duration = 600) {
  if (!video.length || video.length > 250 * 1024 * 1024) throw new Error('字幕识别视频为空或超过 250MB');
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(video)], { type: 'video/mp4' }), 'source.mp4');
  form.append('sample_interval', String(Math.max(0.5, Math.min(2, sampleInterval))));
  const response = await speechRequest(config, 'video/subtitles', form, 10 * 60_000);
  let data: unknown;
  try { data = JSON.parse((await speechBody(response, 4 * 1024 * 1024)).toString('utf8')); }
  catch { throw new Error('字幕 OCR 接口未返回有效结果'); }
  const raw = data as { segments?: unknown[]; duration?: number; model?: string };
  if (!raw || !Array.isArray(raw.segments) || raw.segments.length > 1200) throw new Error('字幕 OCR 未返回有效分段');
  const segments: SubtitleSegment[] = raw.segments.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const segment = item as Record<string, unknown>;
    if (typeof segment.start !== 'number' || typeof segment.end !== 'number' || typeof segment.text !== 'string' ||
      typeof segment.confidence !== 'number' || !Number.isFinite(segment.start) || !Number.isFinite(segment.end) || !Number.isFinite(segment.confidence) ||
      segment.start < 0 || segment.start >= duration || segment.end > duration + 0.25 || segment.end <= segment.start || !segment.text.trim()) return [];
    return [{ start: segment.start, end: segment.end, text: segment.text.slice(0, 500), confidence: Math.max(0, Math.min(1, segment.confidence)) }];
  });
  return { model: typeof raw.model === 'string' ? raw.model : 'rapidocr-zh', source: 'ocr' as const, segments };
}

export async function synthesizeSpeech(config: SpeechConfig, text: string): Promise<Buffer> {
  if (!text.trim() || text.length > 1200) throw new Error('单镜头配音文本为空或超过 1200 字符');
  const response = await speechRequest(config, 'speech', JSON.stringify({ model: config.speechModel, voice: config.voice, input: text, response_format: 'wav' }));
  const buffer = await speechBody(response, 16 * 1024 * 1024);
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') throw new Error('配音接口未返回有效 WAV 文件');
  return buffer;
}
