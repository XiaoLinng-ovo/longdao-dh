import { OriginalSpeechError } from './original-speech-errors.js';
import { MAX_SUPPORTED_VIDEO_CLIP_SECONDS, MAX_DECODED_VIDEO_CLIP_SECONDS } from './ai-providers/seedance-capabilities.js';

export const ORIGINAL_FRAME_RATE = 24;
// Decoding an official frame-duration tail does not extend the paid request.
export const ORIGINAL_MAX_RENDERED_SEGMENT_SECONDS = MAX_DECODED_VIDEO_CLIP_SECONDS;

export type OriginalSegmentTiming = {
  outputStartSeconds: number;
  outputEndSeconds: number;
  frameTiming: {
    version: 'frame-grid-v1';
    frameRate: 24;
    startFrame: number;
    endFrame: number;
    requestedDurationSeconds: number;
    quantizationSeconds: number;
  };
  speechTiming: {
method: 'tts-duration-estimated' | 'model-native-asr' | 'model-native-estimated' | 'disabled';
    sourceDurationSeconds: number;
    tempo: number;
    outputStartSeconds: number;
    outputEndSeconds: number;
    trailingPaddingSeconds: number;
  };
};

/** End frames are exclusive. TTS duration is not word alignment or silence detection. */
export function planOriginalTiming(input: {
  startFrame: number;
  requestedDurationSeconds: number;
  speechDurationSeconds: number;
  maxSpeechTempo?: number;
}): OriginalSegmentTiming {
  const { startFrame, requestedDurationSeconds, speechDurationSeconds } = input;
  if (!Number.isSafeInteger(startFrame) || startFrame < 0 ||
    !Number.isFinite(requestedDurationSeconds) || requestedDurationSeconds < 0.5 || requestedDurationSeconds > MAX_SUPPORTED_VIDEO_CLIP_SECONDS ||
    !Number.isFinite(speechDurationSeconds) || speechDurationSeconds < 0.3 || speechDurationSeconds > MAX_DECODED_VIDEO_CLIP_SECONDS) {
    throw new Error('原创镜头时间参数无效');
  }
  // Round up legacy fractional speech so frame quantization never cuts off its tail.
  const frameCount = Math.ceil(requestedDurationSeconds * ORIGINAL_FRAME_RATE - 1e-9);
  const endFrame = startFrame + frameCount;
  if (endFrame > 180 * ORIGINAL_FRAME_RATE) throw new Error('成片超过180秒');
  const duration = frameCount / ORIGINAL_FRAME_RATE;
  const tempo = Math.max(1, speechDurationSeconds / duration);
  const maxTempo=input.maxSpeechTempo??2;
  if(!Number.isFinite(maxTempo)||maxTempo<1||maxTempo>2)throw new Error('配音速度上限无效');
  if (tempo > maxTempo + 1e-9) throw new OriginalSpeechError('ORIGINAL_SPEECH_TOO_LONG', '配音超出镜头自然朗读时长，请精简口播或延长成片时长后重新确认；不会自动改词或明显加速');
  const speechDuration = Math.min(duration, speechDurationSeconds / tempo);
  const outputStartSeconds = startFrame / ORIGINAL_FRAME_RATE;
  return {
    outputStartSeconds, outputEndSeconds: endFrame / ORIGINAL_FRAME_RATE,
    frameTiming: { version: 'frame-grid-v1', frameRate: ORIGINAL_FRAME_RATE, startFrame, endFrame,
      requestedDurationSeconds, quantizationSeconds: duration - requestedDurationSeconds },
    speechTiming: { method: 'tts-duration-estimated', sourceDurationSeconds: speechDurationSeconds, tempo,
      outputStartSeconds, outputEndSeconds: outputStartSeconds + speechDuration,
      trailingPaddingSeconds: duration - speechDuration },
  };
}
