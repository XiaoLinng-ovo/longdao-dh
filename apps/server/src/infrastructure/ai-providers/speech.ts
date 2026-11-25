import { query } from '../postgres.js';
import { getWorkspaceSetting } from '../../modules/settings/service.js';
import { getPlatformCapabilityConfig } from './platform-config.js';
import { RequestTimeoutError, withRequestDeadline } from '../request-deadline.js';
import { acquireSpeechSlot } from '../speech-tenancy.js';
import { assertCurrentTaskAccess } from '../task-access-context.js';

export type TranscriptSegment = { start: number; end: number; text: string; avg_logprob?:number; no_speech_prob?:number; compression_ratio?:number; words?:{word:string;start:number;end:number;probability:number}[] };
export type Transcript = {text:string;segments:TranscriptSegment[];language?:string;language_probability?:number;model?:string};
export class SpeechProviderError extends Error {
  constructor(readonly code:string, message:string, readonly stage='transcription', readonly retryable=false) {
    super(message); this.name='SpeechProviderError';
  }
}
export type SpeechSettings = { configId: string; transcriptionModel: string; speechModel: string; voice: string };
export type SpeechConfig = SpeechSettings & { baseUrl: string; apiKey: string; workspaceId?:string; sourceRevision?:number|null; bindingUpdatedAt?:string };
export const defaultSpeechSettings: SpeechSettings = { configId: '', transcriptionModel: 'faster-whisper-large-v3-turbo', speechModel: 'kokoro-zh', voice: 'zf_001' };

export async function speechSettings(workspaceId: string): Promise<SpeechSettings> {
  const settings = await getWorkspaceSetting(workspaceId, 'api-credentials');
  const value = settings.providers.fission_audio?.publicConfig ?? {};
  return Object.fromEntries(Object.entries(defaultSpeechSettings).map(([key, fallback]) => [key, typeof value[key] === 'string' ? value[key] : fallback])) as SpeechSettings;
}

export async function speechConfig(workspaceId: string, capability: 'transcription' | 'speech' = 'transcription'): Promise<SpeechConfig> {
  const platform = await getPlatformCapabilityConfig(capability);
  if (platform) return { ...defaultSpeechSettings,workspaceId, baseUrl: platform.baseUrl, apiKey: platform.apiKey,
    configId: platform.identity.sourceConfigId ?? `platform:${capability}`, sourceRevision:platform.identity.sourceRevision,
    bindingUpdatedAt:new Date(platform.identity.configUpdatedAt).toISOString(),
    ...(capability === 'transcription' ? { transcriptionModel: platform.model } : { speechModel: platform.model, voice: platform.voice }) };
  throw new SpeechProviderError('SPEECH_NOT_CONFIGURED','平台内部语音服务尚未配置，请联系平台管理员',capability);
}

function endpoint(config: SpeechConfig, path: string) {
  const base = config.baseUrl.trim().replace(/\/+$/, '');
  const route = path === 'models' || path.startsWith('video/') ? path : `audio/${path}`;
  return `${base}${base.endsWith('/v1') ? '' : '/v1'}/${route}`;
}

async function speechRequest(config: SpeechConfig, path: string, body: FormData | string, timeoutMs = 120_000, signal?: AbortSignal, units=1) {
  const operation = path === 'transcriptions' ? '口播转写' : path === 'video/subtitles' ? '字幕识别' : '新配音';
  let response: Response;
  const finish=config.workspaceId ? await acquireSpeechSlot(config.workspaceId,path==='speech'?'tts':path==='transcriptions'?'asr':'ocr',units,signal) : async()=>{};
  try { await assertCurrentTaskAccess(); }
  catch (error) { await finish(false); throw error; }
  try {
    response = await fetch(endpoint(config, path), { method: 'POST', redirect:'error', headers: { Authorization: `Bearer ${config.apiKey}`,
      ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}) }, body, signal: signal ?? AbortSignal.timeout(timeoutMs) });
  } catch { await finish(false);throw new SpeechProviderError('SPEECH_CONNECTION_FAILED','语音接口连接失败或超时，请检查语音服务配置',path,true); }
  if (!response.ok) {
    await finish(false);
    let inputFailure: { code: string; message: string } | undefined;
    if (response.status === 422) {
      try {
        const body = JSON.parse((await speechBody(response, 8192)).toString('utf8'));
        const failures: Record<string, { code: string; message: string }> = {
          '未检测到可识别口播，请确认原片有清晰人声': { code: 'SPEECH_NO_SPEECH', message: '未检测到可识别口播' },
          '音频无法解码，请检查原视频音轨': { code: 'SPEECH_AUDIO_DECODE_FAILED', message: '音频无法解码，请检查原视频音轨' },
          '本地转写支持不超过 10 分钟的音频': { code: 'SPEECH_AUDIO_DURATION_INVALID', message: '语音音频时长无效或超过 10 分钟' },
          '转写分段超过平台上限，请缩短音频': { code: 'SPEECH_SEGMENT_LIMIT', message: '转写分段超过平台上限' },
        };
        if (typeof body?.detail === 'string' && Object.hasOwn(failures, body.detail)) inputFailure = failures[body.detail];
      } catch { /* Do not expose untrusted provider error bodies. */ }
    } else await response.body?.cancel();
    if (response.status === 429) throw new SpeechProviderError('SPEECH_BUSY','本地语音服务正在处理其他任务，请稍后重试',path,true);
    if (inputFailure) throw new SpeechProviderError(inputFailure.code,inputFailure.message,path);
    if (response.status === 422) throw new SpeechProviderError('SPEECH_INPUT_INVALID',operation+'输入无效，请检查文件和内容',path);
    throw new SpeechProviderError('SPEECH_API_UNAVAILABLE',operation+'接口返回 HTTP '+response.status,path,[408,500,502,503,504].includes(response.status));
  }
  if(!response.body) {await finish(false);throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','语音接口返回空内容',path);}
  const reader=response.body.getReader();
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {const next=await reader.read();if(next.done){await finish(true);controller.close();}else controller.enqueue(next.value);}
      catch(error){await finish(false);controller.error(error);}
    },
    async cancel(){await reader.cancel();await finish(false);},
  }),{status:response.status,headers:response.headers});
}

export function validateTranscript(value: unknown, duration: number): Transcript {
  const invalid = (message:string):never => {throw new SpeechProviderError('SPEECH_RESPONSE_INVALID',message);};
  if (!Number.isFinite(duration) || duration <= 0) return invalid('原视频时长无效');
  const raw = value as Transcript;
  if (!raw || !Array.isArray(raw.segments) || !raw.segments.length || raw.segments.length > 500) return invalid('转写接口未返回分段时间戳，请使用支持 verbose_json 的转写模型');
  let previousEnd = 0;
  const segments = raw.segments.map(item => {
    const s = item as TranscriptSegment;
    if (!s || !Number.isFinite(s.start) || !Number.isFinite(s.end) || s.start < 0 || s.start >= duration || s.end <= s.start || s.start < previousEnd - 0.1 || s.end > duration + 0.25 || typeof s.text !== 'string' || !s.text.trim()) return invalid('口播时间戳无效或超出原视频范围');
    previousEnd = s.end;
    const quality:Partial<TranscriptSegment>={};
    for(const key of ['avg_logprob','no_speech_prob','compression_ratio'] as const) {
      const n=s[key];
      if(n!==undefined) {
        if(typeof n!=='number'||!Number.isFinite(n)||(key==='no_speech_prob'&&(n<0||n>1))||(key==='compression_ratio'&&n<0)) return invalid('口播识别质量字段无效');
        quality[key]=n;
      }
    }
    if(s.words!==undefined) {
      if(!Array.isArray(s.words)||s.words.length>2000)return invalid('口播逐词结果无效');
      quality.words=s.words.map(w=>{
        if(!w||typeof w.word!=='string'||!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<s.start-0.1||w.end>s.end+0.1||w.end<w.start||!Number.isFinite(w.probability)||w.probability<0||w.probability>1)return invalid('口播逐词时间或概率无效');
        return {word:w.word,start:w.start,end:w.end,probability:w.probability};
      });
    }
    return { start: s.start, end: Math.min(s.end, duration), text: s.text.trim().slice(0, 2000),...quality };
  });
  if(raw.language_probability!==undefined&&(!Number.isFinite(raw.language_probability)||raw.language_probability<0||raw.language_probability>1))return invalid('口播语言概率无效');
  return { text: segments.map(s => s.text).join(' '), segments,
    ...(typeof raw.language==='string'?{language:raw.language}:{}),
    ...(raw.language_probability!==undefined?{language_probability:raw.language_probability}:{}),
    ...(typeof raw.model==='string'?{model:raw.model}:{}) };
}

async function speechBody(response: Response, maxBytes: number, signal?:AbortSignal): Promise<Buffer> {
  if (!response.body) throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','语音接口返回空内容','response-body');
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  const abort=()=>{void reader.cancel(signal?.reason).catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  let size = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      let item:ReadableStreamReadResult<Uint8Array>;
      try {item=await reader.read();}
      catch {throw new SpeechProviderError('SPEECH_CONNECTION_FAILED','语音接口响应传输中断','response-body',true);}
      signal?.throwIfAborted();
      if (item.done) break;
      size += item.value.length;
      if (size > maxBytes) throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','语音接口响应超过大小限制','response-body');
      chunks.push(item.value);
    }
  } finally {
    signal?.removeEventListener('abort',abort);
    try {await reader.cancel();}catch{/* Preserve the original read error. */}
  }
  return Buffer.concat(chunks);
}

export async function transcribeSpeech(config: SpeechConfig, audio: Buffer, duration: number, timeoutMs = 15 * 60_000) {
  const form = new FormData();
  const wav=audio.toString('ascii',0,4)==='RIFF'&&audio.toString('ascii',8,12)==='WAVE';
  form.append('file', new Blob([new Uint8Array(audio)], { type: wav?'audio/wav':'audio/mpeg' }), wav?'source.wav':'source.mp3');
  form.append('language','zh'); form.append('temperature','0');
  form.append('model', config.transcriptionModel); form.append('response_format', 'verbose_json'); form.append('timestamp_granularities[]', 'segment');
  try {
    return await withRequestDeadline(timeoutMs, async signal => {
      for(let attempt=0;attempt<3;attempt++) {
        await assertCurrentTaskAccess();
        try {
          const response=await speechRequest(config,'transcriptions',form,timeoutMs,signal,duration);
          const body=await speechBody(response,2*1024*1024,signal);
          let data:unknown;
          try {data=JSON.parse(body.toString('utf8'));}
          catch {throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','转写接口未返回有效的 JSON');}
          return {...validateTranscript(data,duration),model:config.transcriptionModel};
        }catch(error) {
          if(!(error instanceof SpeechProviderError)||!error.retryable||attempt===2||signal.aborted)throw error;
          await new Promise<void>((resolve,reject)=>{
            const abort=()=>{clearTimeout(timer);reject(signal.reason);};
            const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},250*2**attempt);
            signal.addEventListener('abort',abort,{once:true});
            if(signal.aborted)abort();
          });
        }
      }
      throw new SpeechProviderError('SPEECH_CONNECTION_FAILED','口播识别重试次数已用尽','transcription',true);
    });
  } catch (error) {
    if (error instanceof RequestTimeoutError) throw new SpeechProviderError('SPEECH_TIMEOUT','口播识别超时，请检查语音服务负载','transcription',true);
    throw error;
  }
}

export type SubtitleSegment = { start: number; end: number; text: string; confidence: number };

export async function assertSubtitleOcrAvailable(config:SpeechConfig, requireTranscription=false) {
  await assertCurrentTaskAccess();
  try {
    const response=await fetch(endpoint(config,'models'),{redirect:'error',headers:{Authorization:`Bearer ${config.apiKey}`},signal:AbortSignal.timeout(15000)});
    if(!response.ok){await response.body?.cancel();throw new Error('OCR model listing failed');}
    const result=JSON.parse((await speechBody(response,1024*1024)).toString('utf8')) as {data?:{id?:string;capability?:string}[]};
    if(!Array.isArray(result.data)||!result.data.some(model=>model.capability==='subtitle-ocr'&&typeof model.id==='string'))throw new Error('OCR capability missing');
    if(requireTranscription&&!result.data.some(model=>model.id===config.transcriptionModel&&(!model.capability||model.capability==='transcription')))
      throw new SpeechProviderError('SPEECH_MODEL_UNAVAILABLE','配置的口播识别模型不可用，尚未提交新视频','transcription-preflight');
  }catch(error){
    if(error instanceof SpeechProviderError)throw error;
    throw Object.assign(new Error('字幕 OCR 检查不可用，请先配置支持字幕识别的内部语音服务；尚未提交新视频'),{code:'SUBTITLE_OCR_UNAVAILABLE'});
  }
}

export async function extractBurnedSubtitles(config: SpeechConfig, video: Buffer, sampleInterval: number, duration = 600, options?:{strict:boolean;timeoutMs?:number}) {
  try {
    return await withRequestDeadline(options?.timeoutMs??10*60_000,signal=>readBurnedSubtitles(config,video,sampleInterval,duration,options,signal));
  }catch(error){
    if(error instanceof RequestTimeoutError)throw new SpeechProviderError('SPEECH_TIMEOUT','字幕识别超时','video/subtitles',true);
    throw error;
  }
}

async function readBurnedSubtitles(config:SpeechConfig,video:Buffer,sampleInterval:number,duration:number,options:{strict:boolean;timeoutMs?:number}|undefined,signal:AbortSignal) {
  if (!video.length || video.length > 250 * 1024 * 1024) throw new SpeechProviderError('SPEECH_INPUT_INVALID','字幕识别视频为空或超过 250MB','video/subtitles');
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(video)], { type: 'video/mp4' }), 'source.mp4');
  form.append('sample_interval', String(Math.max(0.5, Math.min(2, sampleInterval))));
  const response = await speechRequest(config, 'video/subtitles', form, options?.timeoutMs??10*60_000,signal,duration);
  let data: unknown;
  try { data = JSON.parse((await speechBody(response, 4 * 1024 * 1024,signal)).toString('utf8')); }
  catch { throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','字幕 OCR 接口未返回有效结果','video/subtitles'); }
  const raw = data as { segments?: unknown[]; duration?: number; model?: string };
  if (!raw || !Array.isArray(raw.segments) || raw.segments.length > 1200) throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','字幕 OCR 未返回有效分段','video/subtitles');
  const segments: SubtitleSegment[] = raw.segments.flatMap(item => {
    if (!item || typeof item !== 'object') {
      if(options?.strict)throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','字幕 OCR 分段无效','video/subtitles');
      return [];
    }
    const segment = item as Record<string, unknown>;
    if (typeof segment.start !== 'number' || typeof segment.end !== 'number' || typeof segment.text !== 'string' ||
      typeof segment.confidence !== 'number' || !Number.isFinite(segment.start) || !Number.isFinite(segment.end) || !Number.isFinite(segment.confidence) ||
      segment.start < 0 || segment.start >= duration || segment.end > duration + 0.25 || segment.end <= segment.start || !segment.text.trim() ||
      (options?.strict&&(segment.confidence<0||segment.confidence>1))) {
      if(options?.strict)throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','字幕 OCR 分段无效','video/subtitles');
      return [];
    }
    return [{ start: segment.start, end: segment.end, text: segment.text.slice(0, 500), confidence: Math.max(0, Math.min(1, segment.confidence)) }];
  });
  return { model: typeof raw.model === 'string' ? raw.model : 'rapidocr-zh', source: 'ocr' as const, segments };
}

export async function synthesizeSpeech(config: SpeechConfig, text: string, signal?: AbortSignal): Promise<Buffer> {
  if (!text.trim() || text.length > 1200) throw new Error('单镜头配音文本为空或超过 1200 字符');
  const response = await speechRequest(config, 'speech', JSON.stringify({ model: config.speechModel, voice: config.voice, input: text, response_format: 'wav' }),120_000,signal ? AbortSignal.any([signal,AbortSignal.timeout(120_000)]) : undefined,text.length);
  const buffer = await speechBody(response, 16 * 1024 * 1024);
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') throw new Error('配音接口未返回有效 WAV 文件');
  return buffer;
}
