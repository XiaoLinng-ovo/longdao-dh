import { mediaTool,localVideoFormats } from './speech-media.js';
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export type NativeAudioSurvey={version:1;method:'native-all-channel-peak';sourceSha256:string;durationSeconds:number;sampleRate:number;channels:number;blocks:{start:number;end:number;silent:boolean}[]};
export function validateNativeAudioSurvey(value:unknown,duration:number,sha:string):NativeAudioSurvey {
  if(!record(value)||value.version!==1||value.method!=='native-all-channel-peak'||!/^[a-f0-9]{64}$/.test(sha)||value.sourceSha256!==sha||!Number.isFinite(duration)||duration<=0||duration>600||value.durationSeconds!==duration||
    !Number.isInteger(value.sampleRate)||Number(value.sampleRate)<8000||Number(value.sampleRate)>192000||!Number.isInteger(value.channels)||Number(value.channels)<1||Number(value.channels)>8||
    !Array.isArray(value.blocks)||!value.blocks.length||value.blocks.length>2048)throw Error('Invalid native audio survey');
  let cursor=0;
  for(const block of value.blocks){
    if(!record(block)||typeof block.start!=='number'||typeof block.end!=='number'||!Number.isFinite(block.start)||!Number.isFinite(block.end)||
      Math.abs(block.start-cursor)>.0001||block.end<=block.start||block.start<0||block.end>duration||typeof block.silent!=='boolean')throw Error('Incomplete native audio survey');
    cursor=block.end;
  }
  if(Math.abs(cursor-duration)>.0001)throw Error('Missing native audio tail');
  return value as NativeAudioSurvey;
}
export function nativeRangeSilent(survey:NativeAudioSurvey,start:number,end:number){
  let cursor=start;
  for(const block of survey.blocks){if(block.end<=cursor)continue;if(block.start>=end)break;if(block.start>cursor+.00001||!block.silent)return false;cursor=Math.min(end,block.end);if(cursor>=end)return true;}
  return false;
}
export function parseNativeAudioSurvey(text:string,duration:number,sampleRate:number,channels:number,sourceSha256:string):NativeAudioSurvey {
  const blocks:NativeAudioSurvey['blocks']=[];
  let start:number|undefined,peak:string|undefined,samples:number|undefined,completed=false,processed=0;
  const flush=()=>{
    if(start===undefined)return;
    if(peak===undefined||samples===undefined||!Number.isSafeInteger(samples)||samples<1||samples>65536||(!Number.isFinite(Number(peak))&&peak!=='-inf'))throw Error('Invalid native audio statistics');
    if(start<duration){const from=Math.max(0,start),end=Math.min(duration,start+samples/sampleRate);blocks.push({start:from,end,silent:peak==='-inf'});}
  };
  for(const line of text.split(/\r?\n/)){
    const frame=line.match(/^frame:\d+\s+pts:(-?\d+)\s+pts_time:(-?\d+(?:\.\d+)?)/);
    if(frame){
      flush();
      const nativeTime=Number(frame[1])/sampleRate;
      if(!Number.isFinite(nativeTime)||Math.abs(nativeTime-Number(frame[2]))>.002)throw Error('Unsupported native audio time base');
      start=nativeTime;peak=undefined;samples=undefined;
    }
    else if(line.startsWith('lavfi.astats.Overall.Peak_level='))peak=line.split('=')[1];
    else if(line.startsWith('lavfi.astats.Overall.Number_of_samples='))samples=Number(line.split('=')[1]);
    else if(line.startsWith('out_time_us='))processed=Number(line.split('=')[1])/1000000;
    else if(line==='progress=end')completed=true;
  }
  flush();
  if(!completed||!Number.isFinite(processed)||processed<duration-2/sampleRate)throw Error('Native audio did not reach the tail');
  return validateNativeAudioSurvey({version:1,method:'native-all-channel-peak',sourceSha256,durationSeconds:duration,sampleRate,channels,blocks},duration,sourceSha256);
}
export async function surveyNativeAudio(path:string,duration:number,sampleRate:number,channels:number,sha:string){
  if(!Number.isInteger(sampleRate)||sampleRate<8000||sampleRate>192000||!Number.isInteger(channels)||channels<1||channels>8)throw Error('Unsupported native audio layout');
  const raw=await mediaTool(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-threads','1','-protocol_whitelist','file,pipe','-format_whitelist',localVideoFormats,'-i',path,
    '-map','0:a:0','-vn','-af','asetnsamples=n=65536:p=0,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level+Number_of_samples,ametadata=mode=print:file=-',
    '-progress','pipe:1','-f','null','-'],undefined,120000);
  return parseNativeAudioSurvey(raw.toString('utf8'),duration,sampleRate,channels,sha);
}
export function isVerifiedSilentReference(value:Record<string,unknown>){
  if(value.audioAnalyzed!==true||value.hasAudioTrack!==true||value.noSpeech!==true||value.noSpeechReason!=='verified-digital-silence'||typeof value.audioSourceSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.audioSourceSha256))return false;
  try{const survey=validateNativeAudioSurvey(value.audioSilenceEvidence,Number(value.durationSeconds),value.audioSourceSha256);return nativeRangeSilent(survey,0,survey.durationSeconds);}catch{return false;}
}
