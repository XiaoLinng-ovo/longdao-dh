import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectMedia, localVideoFormats, mediaTool } from './speech-media.js';
import { validateReferenceMedia, type AudioChunkPlan } from './reference-analysis-policy.js';
import { validateTranscript, type Transcript, type TranscriptSegment } from './ai-providers/speech.js';
import { surveyNativeAudio } from './reference-native-audio.js';
import { createHash } from 'node:crypto';
import { hasCompleteWordAlignment } from './reference-boundary-recovery.js';

export async function withReferenceAudio<T>(bytes: Buffer, duration: number,
  run: (slice: (start: number, end: number) => Promise<Buffer>, pauses: () => Promise<number[]>,survey:()=>ReturnType<typeof surveyNativeAudio>) => Promise<T>) {
  validateReferenceMedia(duration, bytes.length);
  const directory = await mkdtemp(join(tmpdir(), 'reference-audio-'));
  try {
    const input = join(directory, 'source.bin');
    await writeFile(input, bytes);
    const media = await inspectMedia(input, true);
    validateReferenceMedia(media.duration, bytes.length);
    if (Math.abs(media.duration - duration) > 0.25 || !media.streams.some(s => s.codec_type === 'audio'))
      throw Object.assign(new Error('音轨或时长与解析素材不一致'), { code: 'REFERENCE_AUDIO_SOURCE_CHANGED' });
    return await run(async (start, end) => {
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > duration || end - start > 32)
        throw new Error('Invalid audio extraction range');
      return mediaTool(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-threads', '1',
        '-protocol_whitelist', 'file,pipe', '-format_whitelist', localVideoFormats,
        '-ss', String(start), '-i', input, '-t', String(end - start), '-vn', '-ac', '1', '-ar', '16000',
        '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1'], undefined, 60000);
    }, async () => {
      const pcm=await mediaTool(process.env.FFMPEG_PATH || 'ffmpeg',['-v','error','-threads','1',
        '-protocol_whitelist','file,pipe','-format_whitelist',localVideoFormats,'-i',input,
        '-vn','-ac','1','-ar','4000','-c:a','pcm_s16le','-f','s16le','pipe:1'],undefined,120000);
      return referencePauseBoundaries(pcm,4000,duration);
    },async()=>{
      const audio=media.streams.filter(stream=>stream.codec_type==='audio');
      if(audio.length!==1)throw Error('Multiple tracks cannot prove whole-source silence');
      return surveyNativeAudio(input,duration,Number(audio[0].sample_rate),Number(audio[0].channels),createHash('sha256').update(bytes).digest('hex'));
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

// Low-energy acoustic pauses only: this is not a claim that music/noise contains no speech.
export function referencePauseBoundaries(pcm:Buffer,sampleRate:number,duration:number) {
  const boundaries:number[]=[];
  const frameSamples=Math.round(sampleRate*.02),frameBytes=frameSamples*2;
  let quietStart:number|undefined;
  for(let offset=0;offset+frameBytes<=pcm.length;offset+=frameBytes) {
    let power=0;
    for(let i=offset;i<offset+frameBytes;i+=2)power+=pcm.readInt16LE(i)**2;
    const time=offset/(sampleRate*2),quiet=Math.sqrt(power/frameSamples)<160;
    if(quiet&&quietStart===undefined)quietStart=time;
    if((!quiet||offset+2*frameBytes>pcm.length)&&quietStart!==undefined) {
      if(time-quietStart>=.25)boundaries.push(Math.min(duration,(quietStart+time)/2));
      quietStart=undefined;
    }
  }
  return boundaries;
}

// Only near-digital silence can bypass ASR; music and unrecognized speech cannot.
export function isSilentReferenceWav(wav: Buffer): boolean {
  if (wav.length < 44 || wav.toString('ascii',0,4) !== 'RIFF' || wav.toString('ascii',8,12) !== 'WAVE') return false;
  let offset = 12, pcm: Buffer | undefined, validFormat = false;
  while (offset + 8 <= wav.length) {
    const key = wav.toString('ascii', offset, offset+4), size = wav.readUInt32LE(offset+4);
    const start = offset+8;
    if (key === 'fmt ' && size >= 16 && start+16 <= wav.length)
      validFormat = wav.readUInt16LE(start) === 1 && wav.readUInt16LE(start+2) === 1 && wav.readUInt32LE(start+4) === 16000 && wav.readUInt16LE(start+14) === 16;
    if (key === 'data') { pcm = wav.subarray(start, Math.min(wav.length, start+size)); break; }
    if (size > wav.length-start) return false;
    offset = start + size + (size % 2);
  }
  if (!validFormat || !pcm || pcm.length < 3200 || pcm.length % 2) return false;
  let power = 0, peak = 0;
  for (let i=0;i<pcm.length;i+=2) { const value = pcm.readInt16LE(i); power += value*value; peak = Math.max(peak, Math.abs(value)); }
  return peak <= 32 && Math.sqrt(power / (pcm.length/2)) <= 8;
}

export function mergeReferenceAudio(chunks: { plan: AudioChunkPlan; transcript: Transcript | null; silent: boolean }[], duration: number): Transcript {
  let end = 0;
  const output: TranscriptSegment[] = [];
  for (const { plan, transcript, silent } of chunks) {
    if (Math.abs(plan.start-end) > 0.00001) throw new Error('Audio chunk coverage has a gap');
    end = plan.end;
    if (silent && transcript === null) continue;
    const local = validateTranscript(transcript, plan.inputEnd-plan.inputStart);
    for (const segment of local.segments) {
      if(segment.words?.length&&!hasCompleteWordAlignment(segment))throw Object.assign(new Error('逐词依据与分段原句不完整对应'),{code:'REFERENCE_AUDIO_BOUNDARY_UNCERTAIN'});
      const words = segment.words?.length?segment.words.filter(w => {
        const middle = (w.start+w.end)/2 + plan.inputStart;
        return middle >= plan.start && middle < plan.end;
      }):undefined;
      const absoluteStart = segment.start+plan.inputStart, absoluteEnd = segment.end+plan.inputStart;
      if (words) {
        if (!words.length) continue;
        const shifted = words.map(w => ({ ...w, start: w.start+plan.inputStart, end: w.end+plan.inputStart }));
        output.push({ ...segment, text: shifted.map(w=>w.word).join(''), start: shifted[0].start, end: shifted[shifted.length-1].end, words: shifted });
      } else if (absoluteStart >= plan.start-0.1 && absoluteEnd <= plan.end+0.1) {
        output.push({ ...segment, start: Math.max(0, absoluteStart), end: Math.min(duration, absoluteEnd) });
      } else if (absoluteEnd > plan.start && absoluteStart < plan.end) {
        throw Object.assign(new Error('片段边界缺少逐词证据，不能可靠拼接口播'), { code: 'REFERENCE_AUDIO_BOUNDARY_UNCERTAIN' });
      }
    }
  }
  if (Math.abs(end-duration) > 0.00001) throw new Error('Audio chunk coverage is incomplete');
  const sorted = output.sort((a,b)=>a.start-b.start);
  for (let i=1;i<sorted.length;i++) {
    if (sorted[i].start < sorted[i-1].end-0.1) throw Object.assign(new Error('片段重叠词无法可靠去重'), { code: 'REFERENCE_AUDIO_BOUNDARY_UNCERTAIN' });
  }
  if (!sorted.length) return { text: '', segments: [] };
  return validateTranscript({ text: sorted.map(s=>s.text).join(' '), segments: sorted }, duration);
}
