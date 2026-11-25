import type { SubtitleSegment } from './ai-providers/speech.js';
import { OriginalNativeMediaError } from './original-native-media.js';

export type NativeTextInspection={model:string;segments:SubtitleSegment[]};
export type NativeTextReport={method:'subtitle-ocr';model:string;status:'no-text-detected';semanticValidation:'not-assessed'};

export function assertNativeTextFree(result:NativeTextInspection):NativeTextReport {
  // OCR cannot reliably distinguish product labels from overlays. Positive hits require review, not an automatic crop or regeneration.
  if(result.segments.length)throw new OriginalNativeMediaError('ORIGINAL_NATIVE_BURNED_TEXT_REVIEW_REQUIRED',
    '原镜头检测到疑似烧录字幕或商品文字，需要核查；不会重复叠字、自动裁剪画面或重新付费生成',
    {reviewRequired:true,detectedTextCount:result.segments.length,detectedTextJson:JSON.stringify(result.segments),ocrModel:result.model,stage:'native-text-validation'});
  return {method:'subtitle-ocr',model:result.model,status:'no-text-detected',semanticValidation:'not-assessed'};
}
