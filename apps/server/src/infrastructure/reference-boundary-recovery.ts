import type { AudioChunkPlan } from './reference-analysis-policy.js';
import type { Transcript,TranscriptSegment } from './ai-providers/speech.js';
import { createHash } from 'node:crypto';

const normalize=(text:string)=>text.replace(/[\p{P}\p{Z}\s]/gu,'');
export function boundaryInputFingerprint(plan:AudioChunkPlan,transcript:Transcript){
  return createHash('sha256').update(JSON.stringify([[plan.key,plan.start,plan.end,plan.inputStart,plan.inputEnd],
    transcript.segments.map(segment=>[segment.start,segment.end,segment.text,segment.avg_logprob??null,segment.no_speech_prob??null,segment.compression_ratio??null,
      segment.words?.map(word=>[word.word,word.start,word.end,word.probability])??null])])).digest('hex');
}
export function hasCompleteWordAlignment(segment:TranscriptSegment){
  return Boolean(segment.words?.length&&normalize(segment.words.map(word=>word.word).join(''))===normalize(segment.text)&&
    segment.words.every((word,index)=>word.end>word.start&&word.start>=segment.start-.1&&word.end<=segment.end+.1&&
      (!index||word.start>=segment.words![index-1].end-.1)));
}
export function needsBoundaryRecovery(plan:AudioChunkPlan,transcript:Transcript){
  return transcript.segments.some(segment=>{
    const from=segment.start+plan.inputStart,to=segment.end+plan.inputStart;
    if(!segment.words?.length)return to>plan.start&&from<plan.end&&!(from>=plan.start-.1&&to<=plan.end+.1);
    return !hasCompleteWordAlignment(segment);
  });
}
export function boundaryCandidateSupported(original:Transcript,candidate:Transcript){
  if(normalize(original.segments.map(s=>s.text).join(''))!==normalize(candidate.segments.map(s=>s.text).join('')))return false;
  return candidate.segments.length>0&&candidate.segments.every(segment=>hasCompleteWordAlignment(segment)&&
    segment.words!.every(word=>word.probability>=.95)&&(segment.no_speech_prob??0)<.1&&
    (segment.avg_logprob??0)>-.3&&(segment.compression_ratio??1)<2.4);
}
