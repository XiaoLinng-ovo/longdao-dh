import { mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inspectMedia,mediaTool,localVideoFormats} from './speech-media.js';
import {synthesizeSpeech,type SpeechConfig} from './ai-providers/speech.js';
import {remixSubtitles} from './source-remix.js';
import {validateOriginalDuration,type OriginalShot} from './original-plan.js';
import type {RenderedMedia} from './media-renderer.js';
export type OriginalTimeline=OriginalShot&{outputStartSeconds:number;outputEndSeconds:number;providerJobId:string;generatedAssetId:string;providerDurationSeconds:number};
export type OriginalRendered=RenderedMedia&{timeline:OriginalTimeline[];subtitleTiming:'sentence-estimated';voice:string;speechModel:string};
export async function prepareProductReference(bytes:Buffer,size:string):Promise<Buffer>{
  const dir=await mkdtemp(join(tmpdir(),'longdao-product-'));try{
    await writeFile(join(dir,'input'),bytes);
    const [w,h]=size.split('x');
    await mediaTool(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-y','-protocol_whitelist','file,pipe','-format_whitelist','image2,png_pipe,jpeg_pipe,webp_pipe','-i','input','-frames:v','1','-vf',`scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=white`,'product.png'],dir);
    return await readFile(join(dir,'product.png'));
  }finally{await rm(dir,{recursive:true,force:true});}
}
export async function verifyOriginalScene(path: string, expectedSeconds: number) {
  const media = await inspectMedia(path, true);
  const track = media.streams.find(stream => stream.codec_type === 'video');
  if (!track?.width || !track.height || track.width > 4096 || track.height > 4096 || Math.abs(media.duration - expectedSeconds) > 0.5) {
    throw new Error('AI镜头尺寸或时长不符合分镜：请求 ' + expectedSeconds + ' 秒，实际 ' + media.duration + ' 秒；不会压缩更长视频掩盖时长差异，请检查视频接口');
  }
  return media;
}
/** Only accepts independently generated scene bytes. Reference footage is never an input. */
export async function renderOriginalScenes(input:{shots:OriginalShot[];speech:SpeechConfig;size:string;durationSeconds?:number;generate:(shot:OriginalShot,index:number)=>Promise<{bytes:Buffer;providerJobId:string;generatedAssetId:string;generatedSeconds?:number}>;onProgress?:()=>Promise<void>;onStage?:(stage:string)=>Promise<void>;onStepCompleted?:(step:'speech'|'segment')=>Promise<void>}):Promise<OriginalRendered>{
  if(input.durationSeconds!==undefined && input.shots.reduce((sum,shot)=>sum+shot.durationSeconds,0)!==validateOriginalDuration(input.durationSeconds))throw new Error('分镜总时长与所选成片时长不一致，请重新生成分镜');
  const dir=await mkdtemp(join(tmpdir(),'longdao-original-')),ffmpeg=process.env.FFMPEG_PATH||'ffmpeg';
  try{
    const timeline:OriginalTimeline[]=[];let cursor=0;const [w,h]=input.size.split('x').map(Number);
    for(const [index,shot]of input.shots.entries()){
      await input.onStage?.(`镜头 ${index+1}/${input.shots.length}：生成并校验新配音`);
      await input.onProgress?.();
      // Speech is validated first: an unusable speech connection must not trigger paid video calls.
      const wav=await synthesizeSpeech(input.speech,shot.voiceover);await writeFile(join(dir,`voice-${index}.wav`),wav);
      const audio=await inspectMedia(join(dir,`voice-${index}.wav`));if(!audio.streams.some(s=>s.codec_type==='audio')||audio.duration>shot.durationSeconds*2||audio.duration<0.3)throw new Error('新配音与镜头时长差异过大，请调整口播');
      await input.onStepCompleted?.('speech');
      const clip=await input.generate(shot,index);await writeFile(join(dir,`scene-${index}.mp4`),clip.bytes);
      await input.onStage?.(`镜头 ${index+1}/${input.shots.length}：校验视频`);
      const providerDurationSeconds = clip.generatedSeconds ?? shot.durationSeconds;
      const media=await verifyOriginalScene(join(dir,`scene-${index}.mp4`),providerDurationSeconds);
      const duration=input.durationSeconds===undefined?Math.max(0.5,audio.duration):shot.durationSeconds;if(cursor+duration>180)throw new Error('成片超过180秒');
      const audioFilter=audio.duration>duration?`atempo=${audio.duration/duration},apad`:'apad';
      await input.onStage?.(`镜头 ${index+1}/${input.shots.length}：合成配音与字幕`);
      // Burn captions in the segment pass so final concatenation can copy both tracks.
      await writeFile(join(dir,`captions-${index}.ass`),remixSubtitles([{voiceover:shot.voiceover,outputStartSeconds:0,outputEndSeconds:duration}]),'utf8');
      await mediaTool(ffmpeg,['-v','error','-y','-protocol_whitelist','file,pipe','-format_whitelist',localVideoFormats,'-i',`scene-${index}.mp4`,'-i',`voice-${index}.wav`,'-map','0:v:0','-map','1:a:0','-t',String(duration),'-vf',`setpts=${duration/media.duration}*(PTS-STARTPTS),scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,subtitles=captions-${index}.ass`,'-c:v','libx264','-preset','veryfast','-crf','23','-pix_fmt','yuv420p','-af',audioFilter,'-c:a','aac','-ar','48000','-ac','2',`segment-${index}.mp4`],dir);
      await input.onStepCompleted?.('segment');
      timeline.push({...shot,outputStartSeconds:cursor,outputEndSeconds:cursor+duration,providerJobId:clip.providerJobId,generatedAssetId:clip.generatedAssetId,providerDurationSeconds});cursor+=duration;await input.onProgress?.();
    }
    await input.onStage?.('无损拼接成片');
    await writeFile(join(dir,'segments.txt'),timeline.map((_,i)=>`file 'segment-${i}.mp4'`).join('\n'));
    await mediaTool(ffmpeg,['-v','error','-y','-f','concat','-safe','1','-i','segments.txt','-c','copy','-movflags','+faststart','output.mp4'],dir);
    await input.onStage?.('校验成片音画与时长');
    const final=await inspectMedia(join(dir,'output.mp4'),true);
    if(!final.streams.some(s=>s.codec_type==='video')||!final.streams.some(s=>s.codec_type==='audio')||Math.abs(final.duration-cursor)>1)throw new Error('原创成片音画轨道或时长校验失败');
    await input.onStage?.('提取成片封面');
    await mediaTool(ffmpeg,['-v','error','-y','-i','output.mp4','-frames:v','1','poster.png'],dir);
    const buffer=await readFile(join(dir,'output.mp4'));
    return{buffer,mimeType:'video/mp4',byteSize:buffer.length,width:w,height:h,durationSeconds:final.duration,poster:await readFile(join(dir,'poster.png')),kind:'video',timeline,subtitleTiming:'sentence-estimated',voice:input.speech.voice,speechModel:input.speech.speechModel};
  }finally{await rm(dir,{recursive:true,force:true});}
}
