import type { TranscriptSegment } from './ai-providers/speech.js';

export type SavedNativeCaption = {
  voiceover: string; outputStartSeconds: number; outputEndSeconds: number; timeBasis: 'asr-segment' | 'shot';
};
const count=(text:string)=>Array.from(text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase()).length;

export function savedNativeCaptions(shot:{voiceover:string;subtitle?:string},duration:number,
  transcript?:{text:string;segments:TranscriptSegment[]}):SavedNativeCaption[] {
  const text=shot.subtitle?.trim()?shot.subtitle:shot.voiceover;
  const normalize=(value:string)=>value.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
  // Recognition may supply timing, but can never veto or rewrite saved captions.
  if(transcript&&(!transcript.segments.length||normalize(transcript.text)!==normalize(shot.voiceover)||
    normalize(transcript.segments.map(segment=>segment.text).join(''))!==normalize(shot.voiceover)||
    transcript.segments.some((segment,index)=>!Number.isFinite(segment.start)||!Number.isFinite(segment.end)||segment.start<0||segment.end<=segment.start||segment.end>duration||
      (index>0&&segment.start<transcript!.segments[index-1].end))))transcript=undefined;
  // A saved highlight is not a verbatim transcript: keep it once for the whole shot.
  if(!transcript||!count(text)||count(text)!==count(shot.voiceover)||
    text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase()!==shot.voiceover.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase()) {
    return [{voiceover:text,outputStartSeconds:0,outputEndSeconds:duration,timeBasis:'shot'}];
  }
  const chars=Array.from(text);let cursor=0,consumed=0,target=0;
  return transcript.segments.map((segment,index)=>{
    target+=count(segment.text);const start=cursor;
    while(cursor<chars.length&&consumed<target)consumed+=count(chars[cursor++]);
    while(cursor<chars.length&&!count(chars[cursor]))cursor++;
    if(index===transcript.segments.length-1)cursor=chars.length;
    return {voiceover:chars.slice(start,cursor).join(''),outputStartSeconds:segment.start,
      outputEndSeconds:segment.end,timeBasis:'asr-segment' as const};
  }).filter(caption=>caption.voiceover.length>0);
}
