export class OriginalSpeechError extends Error {
  constructor(readonly code: 'ORIGINAL_SPEECH_TOO_LONG' | 'ORIGINAL_SPEECH_CACHE_INVALID' | 'ORIGINAL_SPEECH_INVALID' | 'ORIGINAL_SPEECH_SUBMISSION_UNCERTAIN', message: string) {
    super(message);
    this.name = 'OriginalSpeechError';
  }
}
