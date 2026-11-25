import {SpeechProviderError} from './ai-providers/speech.js';
import {OriginalNativeMediaError} from './original-native-media.js';
import {HttpError} from './http.js';

export type NativeCheckWarning={code:string;stage:'transcription'|'text-inspection';shotIndex:number};

// Only optional content checks degrade. Access, persistence and media failures stay fatal.
export function optionalNativeCheckFailure(error:unknown):error is SpeechProviderError|OriginalNativeMediaError|HttpError {
  return error instanceof SpeechProviderError || error instanceof OriginalNativeMediaError && [
    'ORIGINAL_NATIVE_SCRIPT_MISMATCH','ORIGINAL_NATIVE_RECOGNITION_UNCERTAIN',
    'ORIGINAL_NATIVE_BURNED_TEXT_REVIEW_REQUIRED','ORIGINAL_NATIVE_TEXT_CHECK_UNAVAILABLE',
  ].includes(error.code) || error instanceof HttpError && ['SPEECH_QUOTA_EXCEEDED','SPEECH_QUEUE_FULL','SPEECH_QUEUE_TIMEOUT'].includes(error.code);
}
