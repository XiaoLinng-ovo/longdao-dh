import { getWorkspaceSetting } from '../../modules/settings/service.js';
import { getPlatformCapabilityConfig } from './platform-config.js';
import { RequestTimeoutError, withRequestDeadline } from '../request-deadline.js';
import { acquireSpeechSlot,settleSpeechRequest } from '../speech-tenancy.js';
import { assertCurrentTaskAccess } from '../task-access-context.js';
import {assertSpeechResultScope,type SpeechResultScope} from '../speech-result-scope.js';
import {assertNoUnadaptedFissionSpend} from '../fission-spend-dispatch-guard.js';
import {prepareFissionSpeechSpend,FissionSpeechSpendError} from '../../modules/fission-speech-spend-dispatch.js';

export type TranscriptSegment = { start: number; end: number; text: string; avg_logprob?:number; no_speech_prob?:number; compression_ratio?:number; words?:{word:string;start:number;end:number;probability:number}[] };
export type Transcript = {text:string;segments:TranscriptSegment[];language?:string;language_probability?:number;model?:string};
export class SpeechProviderError extends Error {
  constructor(readonly code:string, message:string, readonly stage='transcription', readonly retryable=false,readonly executionUnknown=false) {
    super(message); this.name='SpeechProviderError';
  }
}
export function isSpeechExecutionUnknown(error:unknown):boolean {
  if(error instanceof FissionSpeechSpendError)return error.executionUnknown;
  if(error instanceof RequestTimeoutError)return true;
  if(error instanceof SpeechProviderError&&error.executionUnknown)return true;
  if(!error||typeof error!=='object'||!('code'in error))return false;
  return ['SPEECH_TIMEOUT','SPEECH_CONNECTION_FAILED'].includes(String(error.code))||
    error.code==='SPEECH_API_UNAVAILABLE'&&'retryable'in error&&error.retryable===true;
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

async function speechRequest(config: SpeechConfig, path: string, body: FormData | string, timeoutMs = 120_000, signal?: AbortSignal, units=1,requestKey?:string,beforeSubmit?:()=>Promise<void>,quotaAcquired=false) {
  const stage=path==='speech'?'speech':path==='transcriptions'?'reference-asr':'reference-ocr';
  const cash=await prepareFissionSpeechSpend({config,stage,body,units,requestKey,
    secondarySelection:primaryModel=>discoverLocalSecondaryAsr({...config,transcriptionModel:primaryModel})});
  if(!cash)await assertNoUnadaptedFissionSpend(stage);
  const operation = path === 'transcriptions' ? '口播转写' : path === 'video/subtitles' ? '字幕识别' : '新配音';
  let response: Response;
  const finish=!quotaAcquired&&config.workspaceId ? await acquireSpeechSlot(config.workspaceId,path==='speech'?'tts':path==='transcriptions'?'asr':'ocr',units,signal,undefined,requestKey) : async()=>{};
  try { await assertCurrentTaskAccess();await beforeSubmit?.();signal?.throwIfAborted();if(cash)await cash.start();else await assertNoUnadaptedFissionSpend(stage); }
  catch (error) { await finish(false); throw error; }
  try {
    response = await fetch(endpoint(config, path), { method: 'POST', redirect:'error', headers: { Authorization: `Bearer ${config.apiKey}`,
      ...(requestKey ? {'X-Idempotency-Key':requestKey} : {}),
      ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}) }, body, signal: signal ?? AbortSignal.timeout(timeoutMs) });
  } catch { await cash?.failed();await finish(false,true);throw new SpeechProviderError('SPEECH_CONNECTION_FAILED','语音接口连接失败或超时，请检查语音服务配置',path,true); }
  await cash?.identify(response.headers.get('x-request-id'));
  if (!response.ok) {
    await cash?.failed();
    await finish(false,Boolean(cash)||[408,500,502,503,504].includes(response.status));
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
    if (response.status === 429) throw new SpeechProviderError('SPEECH_BUSY','本地语音服务正在处理其他任务，请稍后重试',path,true,Boolean(cash));
    if (inputFailure) throw new SpeechProviderError(inputFailure.code,inputFailure.message,path,false,Boolean(cash));
    if (response.status === 422) throw new SpeechProviderError('SPEECH_INPUT_INVALID',operation+'输入无效，请检查文件和内容',path,false,Boolean(cash));
    throw new SpeechProviderError('SPEECH_API_UNAVAILABLE',operation+'接口返回 HTTP '+response.status,path,[408,500,502,503,504].includes(response.status),Boolean(cash));
  }
  if(!response.body) {await cash?.failed();await finish(false,true);throw new SpeechProviderError('SPEECH_CONNECTION_FAILED','语音接口未返回可确认的响应正文',path,true);}
  const reader=response.body.getReader();
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {const next=await reader.read();if(next.done){await finish(true);controller.close();}else controller.enqueue(next.value);}
      catch(error){await cash?.failed();await finish(false,true);controller.error(error);}
    },
    async cancel(){try{await reader.cancel();}finally{await cash?.failed();await finish(false,true);}},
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
      if (size > maxBytes) throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','语音接口响应超过大小限制','response-body',false,true);
      chunks.push(item.value);
    }
  } finally {
    signal?.removeEventListener('abort',abort);
    try {await reader.cancel();}catch{/* Preserve the original read error. */}
  }
  return Buffer.concat(chunks);
}

export async function transcribeSpeech(config: SpeechConfig, audio: Buffer, duration: number, timeoutMs = 15 * 60_000,
  options?: { queueTimeoutMs: number; maxAttempts: number; requestKey?:string; onSlotAcquired?: (queueMs: number) => Promise<void>; beforeSubmit?:()=>Promise<void> }) {
  const form = new FormData();
  const wav=audio.toString('ascii',0,4)==='RIFF'&&audio.toString('ascii',8,12)==='WAVE';
  form.append('file', new Blob([new Uint8Array(audio)], { type: wav?'audio/wav':'audio/mpeg' }), wav?'source.wav':'source.mp3');
  form.append('language','zh'); form.append('temperature','0');
  form.append('model', config.transcriptionModel); form.append('response_format', 'verbose_json'); form.append('timestamp_granularities[]', 'segment');
  if (options) form.append('timestamp_granularities[]', 'word');
  const queuedAt = performance.now();
  const release = options && config.workspaceId
    ? await acquireSpeechSlot(config.workspaceId, 'asr', duration, undefined, options.queueTimeoutMs,options.requestKey) : undefined;
  let succeeded = false, unknownExecution = false, responseCompleted=false;
  try {
    if (options?.onSlotAcquired) await options.onSlotAcquired(Math.round(performance.now() - queuedAt));
    const result = await withRequestDeadline(timeoutMs, async signal => {
      const maxAttempts = options ? Math.max(1, Math.min(3, options.maxAttempts)) : 3;
      for(let attempt=0;attempt<maxAttempts;attempt++) {
        await assertCurrentTaskAccess();
        try {
          const response=await speechRequest(config,'transcriptions',form,timeoutMs,signal,duration,options?.requestKey,options?.beforeSubmit,Boolean(release));
          const body=await speechBody(response,2*1024*1024,signal);
          responseCompleted=true;
          let data:unknown;
          try {data=JSON.parse(body.toString('utf8'));}
          catch {throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','转写接口未返回有效的 JSON');}
          return {...validateTranscript(data,duration),model:config.transcriptionModel};
        }catch(error) {
          if(!(error instanceof SpeechProviderError)||!error.retryable||attempt===maxAttempts-1||signal.aborted||
            (options?.requestKey&&['SPEECH_CONNECTION_FAILED','SPEECH_API_UNAVAILABLE'].includes(error.code)))throw error;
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
    succeeded = true;
    return result;
  } catch (error) {
    unknownExecution = isSpeechExecutionUnknown(error);
    if (error instanceof RequestTimeoutError) throw new SpeechProviderError('SPEECH_TIMEOUT','口播识别超时，请检查语音服务负载','transcription',true);
    throw error;
  } finally {
    await release?.(succeeded||responseCompleted,unknownExecution);
  }
}

export type SubtitleSegment = { start: number; end: number; text: string; confidence: number };

async function assertResultResponseAccess(response:Response,signal:AbortSignal,config:SpeechConfig,operation:'asr'|'ocr',key:string,scope?:SpeechResultScope){
  try{
    await assertCurrentTaskAccess();
    await assertSpeechResultScope(config.workspaceId,operation,key,scope);
    signal.throwIfAborted();
  }catch(error){
    try{await response.body?.cancel();}catch{}
    throw error;
  }
}

// Reconcile an existing synchronous request; this function never submits audio.
export async function readTranscriptionResult(config: SpeechConfig, requestKey:string, duration:number,scope?:SpeechResultScope) {
  if (!/^[a-f0-9]{64}$/.test(requestKey)) throw new SpeechProviderError('SPEECH_INPUT_INVALID','无效的识别请求标识');
  await assertCurrentTaskAccess();
  const workspaceId=await assertSpeechResultScope(config.workspaceId,'asr',requestKey,scope);
  return withRequestDeadline(15000,async signal=>{
    const response=await fetch(endpoint(config,'transcriptions/'+requestKey),{
      redirect:'error',headers:{Authorization:'Bearer '+config.apiKey},signal,
    });
    await assertResultResponseAccess(response,signal,config,'asr',requestKey,scope);
    if(response.status===404||response.status===405){await response.body?.cancel();return {status:'unavailable' as const};}
    if(!response.ok){await response.body?.cancel();throw new SpeechProviderError('SPEECH_RESULT_QUERY_FAILED','识别结果查询暂时不可用','reconciliation',true);}
    let data:unknown;
    try{data=JSON.parse((await speechBody(response,2*1024*1024,signal)).toString('utf8'));}
    catch{throw new SpeechProviderError('SPEECH_RESULT_QUERY_FAILED','识别结果查询返回无效数据','reconciliation',true);}
    await assertResultResponseAccess(response,signal,config,'asr',requestKey,scope);
    if(!data||typeof data!=='object'||!('status' in data))throw new SpeechProviderError('SPEECH_RESULT_QUERY_FAILED','识别结果状态无效');
    if(data.status==='running')return {status:'running' as const};
    const success=data.status==='succeeded';
    if(!success&&data.status!=='failed')throw new SpeechProviderError('SPEECH_RESULT_QUERY_FAILED','识别结果状态无效');
    const transcript=success?validateTranscript('result' in data?data.result:null,duration):null;
    await settleSpeechRequest(workspaceId,'asr',requestKey,success);
    return success ? {status:'succeeded' as const,transcript:transcript!} : {status:'failed' as const};
  });
}

export async function discoverLocalSecondaryAsr(config:SpeechConfig):Promise<{model:string;revision:string}|null> {
  await assertCurrentTaskAccess();
  return withRequestDeadline(15000,async signal=>{
    const response=await fetch(endpoint(config,'models'),{redirect:'error',headers:{Authorization:'Bearer '+config.apiKey},signal});
    if(!response.ok){await response.body?.cancel();return null;}
    const body=JSON.parse((await speechBody(response,1024*1024,signal)).toString('utf8'));
    if(!body||!Array.isArray(body.data)||body.data.length>100)return null;
    const matches=body.data.filter((model:Record<string,unknown>)=>model&&model.owned_by==='local'&&model.capability==='transcription'&&model.fallback_for===config.transcriptionModel&&
      typeof model.id==='string'&&['faster-whisper-small','faster-whisper-large-v3-turbo'].includes(model.id)&&model.id!==config.transcriptionModel&&typeof model.revision==='string'&&/^[a-f0-9]{64}$/.test(model.revision));
    return matches.length===1?{model:matches[0].id,revision:matches[0].revision}:null;
  });
}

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

type SubtitleOptions={strict:boolean;timeoutMs?:number;requireCoverage?:boolean;requestKey?:string;beforeSubmit?:()=>Promise<void>};
export async function extractBurnedSubtitles(config: SpeechConfig, video: Buffer, sampleInterval: number, duration = 600, options?:SubtitleOptions) {
  try {
    return await withRequestDeadline(options?.timeoutMs??10*60_000,signal=>readBurnedSubtitles(config,video,sampleInterval,duration,options,signal));
  }catch(error){
    if(error instanceof RequestTimeoutError)throw new SpeechProviderError('SPEECH_TIMEOUT','字幕识别超时','video/subtitles',true);
    throw error;
  }
}

async function readBurnedSubtitles(config:SpeechConfig,video:Buffer,sampleInterval:number,duration:number,options:SubtitleOptions|undefined,signal:AbortSignal) {
  if (!video.length || video.length > 250 * 1024 * 1024) throw new SpeechProviderError('SPEECH_INPUT_INVALID','字幕识别视频为空或超过 250MB','video/subtitles');
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(video)], { type: 'video/mp4' }), 'source.mp4');
  form.append('sample_interval', String(Math.max(0.5, Math.min(2, sampleInterval))));
  const response = await speechRequest(config, 'video/subtitles', form, options?.timeoutMs??10*60_000,signal,duration,options?.requestKey,options?.beforeSubmit);
  const body=await speechBody(response,4*1024*1024,signal);
  let data: unknown;
  try { data = JSON.parse(body.toString('utf8')); }
  catch { throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','字幕 OCR 接口未返回有效结果','video/subtitles'); }
  return validateBurnedSubtitleResult(data,duration,options);
}

export function validateBurnedSubtitleResult(data:unknown,duration:number,options?:SubtitleOptions) {
  const raw = data as { segments?: unknown[]; duration?: number; model?: string; coverage?:{version?:number;complete?:boolean;processedSeconds?:number;sampleInterval?:number;sampleCount?:number;region?:string} };
  if (!raw || !Array.isArray(raw.segments) || raw.segments.length > 1200) throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','字幕 OCR 未返回有效分段','video/subtitles');
  const c=raw.coverage;
  if(options?.requireCoverage&&(!Number.isFinite(raw.duration)||Math.abs(Number(raw.duration)-duration)>.25||!c||c.version!==1||c.complete!==true||
    typeof c.processedSeconds!=='number'||!Number.isFinite(c.processedSeconds)||c.processedSeconds<duration-.25||c.processedSeconds>duration+.25||
    typeof c.sampleInterval!=='number'||!Number.isFinite(c.sampleInterval)||c.sampleInterval<.5||c.sampleInterval>2||
    !Number.isInteger(c.sampleCount)||Number(c.sampleCount)<1||Number(c.sampleCount)>1201||c.region!=='lower-40-93-percent'))
    throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','字幕 OCR 缺少完整扫描证据','video/subtitles');
  const segments: SubtitleSegment[] = raw.segments.flatMap(item => {
    if (!item || typeof item !== 'object') {
      if(options?.strict)throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','字幕 OCR 分段无效','video/subtitles');
      return [];
    }
    const segment = item as Record<string, unknown>;
    if (typeof segment.start !== 'number' || typeof segment.end !== 'number' || typeof segment.text !== 'string' ||
      typeof segment.confidence !== 'number' || !Number.isFinite(segment.start) || !Number.isFinite(segment.end) || !Number.isFinite(segment.confidence) ||
      segment.start < 0 || segment.start >= duration || segment.end > duration + 0.25 || segment.end <= segment.start || !segment.text.trim() ||
      (options?.strict&&(segment.confidence<0||segment.confidence>1||segment.text.length>500))) {
      if(options?.strict)throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','字幕 OCR 分段无效','video/subtitles');
      return [];
    }
    return [{ start: segment.start, end: segment.end, text: segment.text.slice(0, 500), confidence: Math.max(0, Math.min(1, segment.confidence)) }];
  });
  if(options?.requireCoverage&&segments.some((segment,i)=>i>0&&segment.start<segments[i-1].end-.001))throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','字幕 OCR 时间顺序无效','video/subtitles');
  return { model: typeof raw.model === 'string' ? raw.model : 'rapidocr-zh', source: 'ocr' as const, segments,
    ...(options?.requireCoverage&&c?{coverage:{version:1 as const,complete:true as const,processedSeconds:c.processedSeconds!,sampleInterval:c.sampleInterval!,sampleCount:c.sampleCount!,region:'lower-40-93-percent' as const}}:{}) };
}

export async function readSubtitleResult(config:SpeechConfig,requestKey:string,duration:number,scope?:SpeechResultScope) {
  if(!/^[a-f0-9]{64}$/.test(requestKey))throw new SpeechProviderError('SPEECH_INPUT_INVALID','无效的字幕请求标识');
  await assertCurrentTaskAccess();
  const workspaceId=await assertSpeechResultScope(config.workspaceId,'ocr',requestKey,scope);
  return withRequestDeadline(15000,async signal=>{
    const response=await fetch(endpoint(config,'video/subtitles/'+requestKey),{redirect:'error',headers:{Authorization:'Bearer '+config.apiKey},signal});
    await assertResultResponseAccess(response,signal,config,'ocr',requestKey,scope);
    if(response.status===404||response.status===405){await response.body?.cancel();return {status:'unavailable' as const};}
    if(!response.ok){await response.body?.cancel();throw new SpeechProviderError('SPEECH_RESULT_QUERY_FAILED','字幕结果查询暂时不可用');}
    const body=JSON.parse((await speechBody(response,4*1024*1024,signal)).toString('utf8'));
    await assertResultResponseAccess(response,signal,config,'ocr',requestKey,scope);
    if(body.status==='succeeded'){
      const result=validateBurnedSubtitleResult(body.result,duration,{strict:true,requireCoverage:true});
      await settleSpeechRequest(workspaceId,'ocr',requestKey,true);
      return {status:'succeeded' as const,result};
    }
    if(body.status==='failed'){
      await settleSpeechRequest(workspaceId,'ocr',requestKey,false);
      return {status:'failed' as const};
    }
    if(body.status==='running')return {status:'running' as const};
    throw new SpeechProviderError('SPEECH_RESPONSE_INVALID','字幕结果状态无效');
  });
}

export async function synthesizeSpeech(config: SpeechConfig, text: string, signal?: AbortSignal,options?:{requestKey:string}): Promise<Buffer> {
  if (!text.trim() || text.length > 1200) throw new Error('单镜头配音文本为空或超过 1200 字符');
  const response = await speechRequest(config, 'speech', JSON.stringify({ model: config.speechModel, voice: config.voice, input: text, response_format: 'wav' }),120_000,signal ? AbortSignal.any([signal,AbortSignal.timeout(120_000)]) : undefined,text.length,options?.requestKey);
  const buffer = await speechBody(response, 16 * 1024 * 1024);
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') throw new Error('配音接口未返回有效 WAV 文件');
  return buffer;
}
