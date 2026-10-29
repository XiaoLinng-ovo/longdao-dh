import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { synthesizeSpeech, transcribeSpeech, type SpeechConfig } from './ai-providers/speech.js';
import { inspectMedia, mediaTool } from './speech-media.js';

export async function localSpeechStatus(config: SpeechConfig, operation?: 'transcription' | 'speech') {
  const base = new URL(config.baseUrl);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) throw new Error('当前连接不是本机语音网关');
  const headers = { Authorization: 'Bearer ' + config.apiKey };
  const read = async (path: string) => {
    const response = await fetch(new URL(path, base), { headers, signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('本地语音服务返回 HTTP ' + response.status);
    return response.json();
  };
  const [ready, models, voices] = await Promise.all([read('/ready'), read('/v1/models'), operation === 'transcription' ? Promise.resolve({ voices: [] }) : read('/v1/audio/voices')]);
  const modelIds = (models.data ?? []).map((item: { id: string }) => item.id);
  const availableVoices = (voices.voices ?? []) as { id: string; gender: string; language: string }[];
  if (!ready.ready || (operation !== 'speech' && !ready.transcription) || (operation !== 'transcription' && !ready.speech)) throw new Error('本地语音模型尚未就绪');
  if ((operation !== 'speech' && !modelIds.includes(config.transcriptionModel)) || (operation !== 'transcription' && !modelIds.includes(config.speechModel))) throw new Error('所选语音模型未在本地网关注册');
  if (operation !== 'transcription' && !availableVoices.some(item => item.id === config.voice)) throw new Error('所选音色未在本地网关注册');
  return { ready: true, busy: Boolean(ready.busy), device: String(ready.device), models: modelIds as string[], voices: availableVoices };
}

export async function configuredSpeechStatus(config: SpeechConfig, transcriptionConfig: SpeechConfig = config) {
  const inspect = async (connection: SpeechConfig, operation: 'transcription' | 'speech') => {
    const url = new URL(connection.baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || !connection.apiKey || !(operation === 'speech' ? connection.speechModel : connection.transcriptionModel)) throw new Error('语音连接配置不完整');
    if (!connection.configId.startsWith('platform:') && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return { ...await localSpeechStatus(connection, operation), verified: true };
    // A configuration check must never spend credits or claim successful remote inference.
    return { ready: true, busy: false, device: 'remote', models: [operation === 'speech' ? connection.speechModel : connection.transcriptionModel], voices: [] as { id: string; gender: string; language: string }[], verified: false };
  };
  const [speech, transcription] = await Promise.all([inspect(config, 'speech'), inspect(transcriptionConfig, 'transcription')]);
  const verified = speech.verified && transcription.verified;
  return { ready: true, verified, busy: speech.busy || transcription.busy, models: [...new Set([...transcription.models, ...speech.models])], voices: speech.voices,
    message: verified ? '本地转写与配音模型已就绪' : '转写与配音已配置；标准语音接口尚未进行推理验证，管理员可手动试听（可能计费）' };
}

export async function testLocalSpeech(config: SpeechConfig, transcriptionConfig: SpeechConfig = config) {
  const status = await configuredSpeechStatus(config, transcriptionConfig);
  if (status.busy) throw new Error('语音服务正在处理任务，请稍后测试');
  const started = Date.now();
  const sampleText = '这款保温杯，出门携带很方便。商品价格和规格，请以实际页面为准。';
  const audio = await synthesizeSpeech(config, sampleText);
  const directory = await mkdtemp(join(tmpdir(), 'longdao-speech-test-'));
  const wav = join(directory, 'sample.wav');
  try {
    await writeFile(wav, audio);
    const media = await inspectMedia(wav);
    if (!media.streams.some(item => item.codec_type === 'audio')) throw new Error('试听音频没有可解码音轨');
    const mp3Bytes = await mediaTool(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', '-i', wav, '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-f', 'mp3', 'pipe:1']);
    const transcript = await transcribeSpeech(transcriptionConfig, mp3Bytes, media.duration);
    return { sampleText, transcript, durationSeconds: media.duration, elapsedSeconds: (Date.now() - started) / 1000, audioBase64: audio.toString('base64'), mimeType: 'audio/wav' };
  } finally {
    await unlink(wav).catch(() => undefined);
    await rmdir(directory);
  }
}
