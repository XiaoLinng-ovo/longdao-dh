import { extractSpeechAudio } from './speech-media.js';
import { transcribeSpeech, type SpeechConfig } from './ai-providers/speech.js';

export async function collectTranscriptEvidence(bytes: Buffer, _duration: number, config: SpeechConfig, timeoutMs?: number) {
  try {
    const audio = await extractSpeechAudio(bytes);
    const transcript = await transcribeSpeech(config, audio.buffer, audio.durationSeconds, timeoutMs);
    return {
      audioAnalyzed: true,
      transcript,
      transcriptReviewRequired: true,
      transcriptSource: 'asr' as const,
      asrTranscript: transcript,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : '口播转写失败';
    throw Object.assign(new Error('语音转文字失败，无法进行口播核查：' + message), { code: 'TRANSCRIPT_UNAVAILABLE', cause: error });
  }
}
