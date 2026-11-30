import type { TranscriptSegment } from './ai-providers/speech.js';

export function protectedSpeechTokens(text:string) {
  return text.match(/[$￥¥€£]?[-+−]?\d+(?:[.,:/]\d+)*(?:[%％]|毫米|厘米|毫升|公斤|千克|元|块|克|斤|倍|个|片|件|天|年|月|日|号)?|[零〇一二三四五六七八九十百千万亿两点]+(?:元|块|毫升|厘米|毫米|克|斤|倍|个|片|件|天|年|月|日|号)|[不没无未非勿别否]/g)??[];
}

export function uncertainAcousticSegments(segments:TranscriptSegment[]) {
  return segments.flatMap((segment,index)=>
    (segment.avg_logprob!==undefined&&segment.avg_logprob < -1)||
    (segment.no_speech_prob!==undefined&&segment.no_speech_prob > .6)||
    (segment.compression_ratio!==undefined&&segment.compression_ratio > 2.4)||
    segment.words?.some(word=>word.probability<.2)?[index]:[]);
}

export function assessAcousticRepair(original:TranscriptSegment,candidates:TranscriptSegment[]) {
  const text=candidates.map(segment=>segment.text).join('').trim();
  const words=candidates.flatMap(segment=>segment.words??[]);
  const normalize=(value:string)=>value.replace(/[\p{P}\p{Z}\s]/gu,'');
  const source=normalize(original.text),target=normalize(text);
  const tokensPreserved=JSON.stringify(protectedSpeechTokens(original.text))===JSON.stringify(protectedSpeechTokens(text));
  const highConfidence=words.length>0&&words.every(word=>word.probability>=.95)&&
    candidates.every(segment=>normalize((segment.words??[]).map(word=>word.word).join(''))===normalize(segment.text))&&
    candidates.every(segment=>(segment.no_speech_prob??0)<.1&&(segment.avg_logprob??0)>-0.3&&(segment.compression_ratio??1)<2.4);
  // Major rewrites are proposals only, even when the recognizer reports high confidence.
  let common=0;const counts=new Map<string,number>();
  for(const char of source)counts.set(char,(counts.get(char)??0)+1);
  for(const char of target)if((counts.get(char)??0)>0){common++;counts.set(char,counts.get(char)!-1);}
  const similar=source.length>0&&target.length>0&&Math.abs(source.length-target.length)<=Math.max(2,source.length*.2)&&
    common/Math.max(source.length,target.length)>=.7;
  return {text,eligible:tokensPreserved&&highConfidence&&similar,tokensPreserved,highConfidence,similar,
    reason:!tokensPreserved?'sensitive-token-conflict':!highConfidence?'acoustic-confidence-insufficient':!similar?'meaning-change-risk':'supported-local-candidate'};
}
