import { createHash } from 'node:crypto';
import { validateTranscript, type SpeechConfig } from './ai-providers/speech.js';

export function transcriptBinding(bytes: Buffer, videoId: string, assetId: string, duration: number, config: SpeechConfig): string {
  return createHash('sha256').update(bytes).update(JSON.stringify({
    videoId, assetId, duration, configId: config.configId, baseUrl: config.baseUrl,
    model: config.transcriptionModel, credential: createHash('sha256').update(config.apiKey).digest('hex'),
  })).digest('hex');
}

export function restoreTranscriptCheckpoint(value: unknown, binding: string, duration: number) {
  if (!value || typeof value !== 'object' || !('binding' in value) || value.binding !== binding || !('transcript' in value)) return null;
  try {
    const transcript = validateTranscript(value.transcript, duration);
    const raw = value.transcript as Record<string, unknown>;
    return { ...transcript, model: typeof raw.model === 'string' ? raw.model : '' };
  } catch { return null; }
}
