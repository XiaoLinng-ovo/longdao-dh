import { mediaTimingPolicyVersion, mediaDurationReceipt, type MediaDurationReceipt, type MediaTimingPolicyVersion } from './original-media-timing-policy.js';
import { MAX_DECODED_VIDEO_CLIP_SECONDS } from './ai-providers/seedance-capabilities.js';
import { mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inspectMedia,mediaTool,localVideoFormats} from './speech-media.js';
import {assertNativeTranscript,assertNativeRecognitionQuality,usesSavedCaptionPolicy} from './original-execution.js';
import type {VerifiedNativeTranscript} from './native-transcript-verification.js';
import {savedNativeCaptions,type SavedNativeCaption} from './original-saved-captions.js';
import {optionalNativeCheckFailure,type NativeCheckWarning} from './original-native-checks.js';
import {assertNativeTextFree,type NativeTextInspection,type NativeTextReport} from './original-native-visual.js';
import {inspectNativeScene,planNativeTiming,padNativePcm,OriginalNativeMediaError,type NativeTimingReport} from './original-native-media.js';
import {synthesizeSpeech,validateTranscript,type SpeechConfig,type TranscriptSegment} from './ai-providers/speech.js';
import {remixSubtitles} from './source-remix.js';
import {validateOriginalDuration,type OriginalShot} from './original-plan.js';
import type {RenderedMedia} from './media-renderer.js';
import type {OriginalBoundaryManifest} from './original-boundary-frames.js';
import {verifyOriginalAssembly,OriginalAssemblyError,type OriginalAssemblyIntegrity} from './original-assembly-integrity.js';
import {assembleOriginalAudio,verifyOriginalAudio,ORIGINAL_AUDIO_RATE,OriginalAudioError,type OriginalAudioIntegrity} from './original-audio-integrity.js';
import {planOriginalTiming,ORIGINAL_FRAME_RATE,type OriginalSegmentTiming} from './original-timing.js';
import {withMediaTaskProgress} from './media-task-progress.js';
import {assertCurrentTaskAccess} from './task-access-context.js';
import type {OriginalContinuationBinding} from './original-continuation.js';
import {recreationOptions,recreationOutputSize,type RecreationOptions} from './recreation-options.js';
import {ORIGINAL_NATURAL_SPEECH_TEMPO,type PreparedOriginalSpeech} from './original-speech.js';
export type OriginalTimeline=OriginalShot&OriginalSegmentTiming&{providerJobId:string;generatedAssetId:string;providerDurationSeconds:number;nativeTiming?:NativeTimingReport;nativeTextInspection?:NativeTextReport;nativeTranscript?:VerifiedNativeTranscript;nativeWarnings?:NativeCheckWarning[];savedCaptions?:SavedNativeCaption[];boundaryFrames?:OriginalBoundaryManifest;continuation?:OriginalContinuationBinding};
export type OriginalRendered=RenderedMedia&{mediaDuration?:MediaDurationReceipt;timeline:OriginalTimeline[];subtitleTiming:'sentence-estimated'|'asr-segment-aligned'|'saved-text'|'not-applicable';voice:string;speechModel:string;audioSource?:'model-native';nativeScriptValidation?:'passed'|'human-approved'|'not-requested'|'warning';assemblyIntegrity:OriginalAssemblyIntegrity&{sourceSha256:string};audioIntegrity:OriginalAudioIntegrity;localAudioRepair?:import('./output-audio-repair.js').LocalAudioRepairReceipt};
export async function prepareProductReference(bytes:Buffer,size:string):Promise<Buffer>{
  const dir=await mkdtemp(join(tmpdir(),'longdao-product-'));try{
    await writeFile(join(dir,'input'),bytes);
    const [w,h]=size.split('x');
    await mediaTool(process.env.FFMPEG_PATH||'ffmpeg',['-threads','2','-filter_threads','1','-v','error','-y','-protocol_whitelist','file,pipe','-format_whitelist','image2,png_pipe,jpeg_pipe,webp_pipe','-i','input','-frames:v','1','-vf',`scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=white`,'product.png'],dir);
    return await readFile(join(dir,'product.png'));
  }finally{await rm(dir,{recursive:true,force:true});}
}
export async function verifyOriginalScene(path: string, expectedSeconds: number, signal?: AbortSignal, timingVersion?: MediaTimingPolicyVersion) {
  const version = mediaTimingPolicyVersion(timingVersion);
  const media = await inspectMedia(path, true, signal);
  const track = media.streams.find(stream => stream.codec_type === 'video');
  if (!track?.width || !track.height || track.width > 4096 || track.height > 4096 || !Number.isFinite(media.duration) || media.duration <= 0 || media.duration > MAX_DECODED_VIDEO_CLIP_SECONDS || (version === 1 && Math.abs(media.duration - expectedSeconds) > 0.5)) {
    throw new Error('AI镜头尺寸或时长不符合分镜：请求 ' + expectedSeconds + ' 秒，实际 ' + media.duration + ' 秒；不会压缩更长视频掩盖时长差异，请检查视频接口');
  }
  return media;
}
/** Only accepts independently generated scene bytes. Reference footage is never an input. */
export async function renderOriginalScenes(input:{shots:OriginalShot[];mediaTimingPolicyVersion?:MediaTimingPolicyVersion;nativeAudio?:{model:string;executionPolicy?:string;exactDuration?:boolean;inspectText?:(video:Buffer,duration:number)=>Promise<NativeTextInspection>;transcribe?:(audio:Buffer,duration:number,context?:{assetId:string;expected:string})=>Promise<VerifiedNativeTranscript>};speech?:SpeechConfig;strictSpeech?:boolean;preparedSpeech?:(shot:OriginalShot,index:number)=>Promise<PreparedOriginalSpeech>;options?:RecreationOptions;brand?:Buffer;size:string;durationSeconds?:number;generate:(shot:OriginalShot,index:number)=>Promise<{bytes:Buffer;providerJobId:string;generatedAssetId:string;generatedSeconds?:number;boundaryFrames?:OriginalBoundaryManifest;continuation?:OriginalContinuationBinding}>;onProgress?:()=>Promise<void>;onStage?:(stage:string)=>Promise<void>;onStepCompleted?:(step:'speech'|'segment')=>Promise<void>}):Promise<OriginalRendered>{
  if(input.durationSeconds!==undefined && input.shots.reduce((sum,shot)=>sum+shot.durationSeconds,0)!==validateOriginalDuration(input.durationSeconds))throw new Error('分镜总时长与所选成片时长不一致，请重新生成分镜');
  const options=input.options?recreationOptions(input.options):undefined,voiced=options?.voiceover!==false;
  const timingVersion=mediaTimingPolicyVersion(input.mediaTimingPolicyVersion);
  const totalRequestedSeconds=input.shots.reduce((sum,shot)=>sum+shot.durationSeconds,0);
  const savedTextPolicy=usesSavedCaptionPolicy(input.nativeAudio?.executionPolicy);
  if(voiced&&!input.nativeAudio&&!input.speech)throw new Error('配音配置不可用');
  if(options?.preserveBrand&&!input.brand)throw new Error('品牌图片不可用');
  const dir=await mkdtemp(join(tmpdir(),'longdao-original-')),ffmpeg=process.env.FFMPEG_PATH||'ffmpeg';
  const run=(args:string[])=>withMediaTaskProgress(input.onProgress,signal=>mediaTool(ffmpeg,['-threads','2','-filter_threads','1','-filter_complex_threads','1',...args],dir,undefined,signal));
  const inspect=(path:string,video=false)=>withMediaTaskProgress(input.onProgress,signal=>inspectMedia(path,video,signal));
  try{
    const timeline:OriginalTimeline[]=[],audioSegments:{path:string;sampleCount:number}[]=[];let cursorFrame=0;const [w,h]=(options?recreationOutputSize(options):input.size).split('x').map(Number);
    if(options?.preserveBrand){
      await writeFile(join(dir,'brand-input'),input.brand!);
      // Decode the supplied image before any video generation; never send it to the video provider.
      await run(['-v','error','-y','-protocol_whitelist','file,pipe','-format_whitelist','image2,png_pipe,jpeg_pipe,webp_pipe','-i','brand-input','-frames:v','1','-vf',
        'scale='+Math.round(w*0.18/2)*2+':'+Math.round(h*0.1/2)*2+':force_original_aspect_ratio=decrease','brand.png']);
    }
    const preparedTimings:OriginalSegmentTiming[]=[];
    for(const [index,shot]of input.shots.entries()){
      if(input.nativeAudio)continue;
      await input.onStage?.(`镜头 ${index+1}/${input.shots.length}：${voiced?'生成并校验新配音':'准备无配音字幕'}`);
      await input.onProgress?.();
      // Speech is validated first: an unusable speech connection must not trigger paid video calls.
      if(voiced){
        const wav=input.preparedSpeech?(await input.preparedSpeech(shot,index)).bytes:await withMediaTaskProgress(input.onProgress,signal=>synthesizeSpeech(input.speech!,shot.voiceover,signal));await writeFile(join(dir,`voice-${index}.wav`),wav);
      }else{
        await run(['-v','error','-y','-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t',String(shot.durationSeconds),'-c:a','pcm_s16le',`voice-${index}.wav`]);
      }
      const audio=await inspect(join(dir,`voice-${index}.wav`));if(!audio.streams.some(s=>s.codec_type==='audio')||audio.duration>shot.durationSeconds*2||audio.duration<0.3)throw new Error('新配音与镜头时长差异过大，请调整口播');
      const timing=planOriginalTiming({startFrame:cursorFrame,requestedDurationSeconds:input.durationSeconds===undefined?Math.max(0.5,audio.duration):shot.durationSeconds,speechDurationSeconds:audio.duration,maxSpeechTempo:input.strictSpeech?ORIGINAL_NATURAL_SPEECH_TEMPO:undefined});
      if(!voiced)timing.speechTiming={method:'disabled',sourceDurationSeconds:0,tempo:1,outputStartSeconds:timing.outputStartSeconds,outputEndSeconds:timing.outputStartSeconds,trailingPaddingSeconds:shot.durationSeconds};
      await input.onStepCompleted?.('speech');
      preparedTimings.push(timing);cursorFrame=timing.frameTiming.endFrame;
    }
    cursorFrame=0;let cumulativeAdjustmentSeconds=0;
    for(const [index,shot]of input.shots.entries()){
      let timing=preparedTimings[index];
      let nativeTiming:NativeTimingReport|undefined;
      let nativeTextInspection:NativeTextReport|undefined;
      const clip=await input.generate(shot,index);await writeFile(join(dir,`scene-${index}.mp4`),clip.bytes);
      await input.onStage?.(`镜头 ${index+1}/${input.shots.length}：校验视频`);
      const providerDurationSeconds = clip.generatedSeconds ?? shot.durationSeconds;
      const media=input.nativeAudio?undefined:await withMediaTaskProgress(input.onProgress,signal=>verifyOriginalScene(join(dir,`scene-${index}.mp4`),providerDurationSeconds,signal));
      let nativeTranscript:VerifiedNativeTranscript|undefined;
      const nativeWarnings:NativeCheckWarning[]=[];
      const warn=(stage:NativeCheckWarning['stage'],code:string)=>nativeWarnings.push({stage,code,shotIndex:shot.index});
      if(input.nativeAudio){
        const source=await withMediaTaskProgress(input.onProgress,signal=>inspectNativeScene({path:join(dir,`scene-${index}.mp4`),pcmPath:join(dir,`native-${index}.pcm`),shotIndex:shot.index,signal}));
        const planned=planNativeTiming({measurement:source.measurement,requestedSeconds:shot.durationSeconds,startFrame:cursorFrame,
          shotIndex:shot.index,cumulativeAdjustmentSeconds,mediaTimingPolicyVersion:timingVersion,totalRequestedSeconds,clipCount:input.shots.length,exact:input.nativeAudio.exactDuration??(options?.timingMode==='strict')});
        timing=planned.timing;nativeTiming={...planned.report,sourcePcmSha256:source.sourcePcmSha256};
        cumulativeAdjustmentSeconds=nativeTiming.cumulativeAdjustmentSeconds;
        if(savedTextPolicy){
          await input.onStage?.(`镜头 ${index+1}/${input.shots.length}：检查原片烧录文字`);
          try{
            if(!input.nativeAudio.inspectText)warn('text-inspection','ORIGINAL_NATIVE_TEXT_CHECK_UNAVAILABLE');
            else nativeTextInspection=assertNativeTextFree(await input.nativeAudio.inspectText(clip.bytes,source.measurement.containerSeconds));
          }
          catch(error){
            await assertCurrentTaskAccess();
            if(!optionalNativeCheckFailure(error))throw error;
            warn('text-inspection',error.code);
          }
        }
        await writeFile(join(dir,`audio-${index}.pcm`),padNativePcm(source.pcm,nativeTiming));
        await input.onStage?.(`镜头 ${index+1}/${input.shots.length}：保留原声，音画适配至 ${nativeTiming.outputSeconds.toFixed(3)} 秒`);
        await run(['-v','error','-y','-f','s16le','-ar','48000','-ac','2','-i',`audio-${index}.pcm`,'-c:a','pcm_s16le',`voice-${index}.wav`]);
        const duration=nativeTiming.outputSeconds;
        if(voiced){
          await input.onStage?.('保留模型原声，口播检查仅作提示');
          try {
            if(!input.nativeAudio.transcribe)warn('transcription','SPEECH_NOT_CONFIGURED');
            else {
              const recognized=await input.nativeAudio.transcribe(await readFile(join(dir,'voice-'+index+'.wav')),duration,{assetId:clip.generatedAssetId,expected:shot.voiceover});
              nativeTranscript={...validateTranscript(recognized,duration),...(recognized.humanReview?{humanReview:recognized.humanReview}:{})};
              if(!nativeTranscript.humanReview){assertNativeRecognitionQuality(nativeTranscript);assertNativeTranscript(shot.voiceover,nativeTranscript.text);}
            }
          }catch(error){
            await assertCurrentTaskAccess();
            if(!optionalNativeCheckFailure(error))throw error;
            warn('transcription',error.code);
          }
          if(nativeTranscript)timing.speechTiming={method:'model-native-asr',sourceDurationSeconds:source.measurement.decodedSamples/48000,tempo:1,
            outputStartSeconds:timing.outputStartSeconds+nativeTranscript.segments[0].start,
            outputEndSeconds:timing.outputStartSeconds+nativeTranscript.segments.at(-1)!.end,
            trailingPaddingSeconds:duration-nativeTranscript.segments.at(-1)!.end};
          else timing.speechTiming={method:'model-native-estimated',sourceDurationSeconds:source.measurement.decodedSamples/48000,tempo:1,
            outputStartSeconds:timing.outputStartSeconds,outputEndSeconds:timing.outputEndSeconds,trailingPaddingSeconds:0};
        }else timing.speechTiming={method:'disabled',sourceDurationSeconds:0,tempo:1,outputStartSeconds:timing.outputStartSeconds,outputEndSeconds:timing.outputStartSeconds,trailingPaddingSeconds:duration};
        await input.onStepCompleted?.('speech');
      }
      const videoFrames=timing.frameTiming.endFrame-timing.frameTiming.startFrame,duration=videoFrames/ORIGINAL_FRAME_RATE;
      const audioFilter=timing.speechTiming.tempo>1?`atempo=${timing.speechTiming.tempo},apad`:'apad';
      await input.onStage?.(`镜头 ${index+1}/${input.shots.length}：${voiced?'合成配音与字幕':'合成无配音字幕'}`);
      const savedCaptions=savedNativeCaptions(shot,input.nativeAudio?duration:voiced?duration-timing.speechTiming.trailingPaddingSeconds:duration,
        input.nativeAudio&&!nativeWarnings.some(w=>w.stage==='transcription')?nativeTranscript:undefined,
        input.shots.slice(0,index).reduce((sum,item)=>sum+item.durationSeconds,0));
      const captions=savedCaptions;
      await writeFile(join(dir,`captions-${index}.ass`),remixSubtitles(captions,options?{width:w,height:h,shortVideo:options.targetPlatform!=='general'&&options.targetPlatform!=='youtube'}:undefined),'utf8');
      const nativePadding=nativeTiming?`,tpad=start_mode=clone:start_duration=${nativeTiming.leadingVideoSeconds}:stop_mode=clone:stop_duration=${nativeTiming.trailingVideoSeconds+1/ORIGINAL_FRAME_RATE}`:'';
      const fit=`setpts=${input.nativeAudio?'PTS-STARTPTS':String(duration/media!.duration)+'*(PTS-STARTPTS)'}${nativePadding},scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24`;
      const brandInput=options?.preserveBrand?['-protocol_whitelist','file,pipe','-format_whitelist','png_pipe','-i','brand.png']:[];
      const filters=options?.preserveBrand?['-filter_complex_threads','1','-filter_complex',`[0:v]${fit}[base];[base][1:v]overlay=W-w-${Math.round(w*0.04)}:${Math.round(h*0.04)}:eof_action=repeat,subtitles=captions-${index}.ass[out]`,'-map','[out]']:['-map','0:v:0','-vf',fit+',subtitles=captions-'+index+'.ass'];
      await withMediaTaskProgress(input.onProgress,async signal=>{
        try{
          await mediaTool(ffmpeg,['-threads','2','-filter_threads','1','-filter_complex_threads','1','-v','error','-xerror','-y','-protocol_whitelist','file,pipe','-format_whitelist',localVideoFormats,'-i','scene-'+index+'.mp4',...brandInput,...filters,'-an','-frames:v',String(videoFrames),'-c:v','libx264','-threads','2','-preset','veryfast','-crf','23','-pix_fmt','yuv420p','segment-'+index+'.mp4'],dir,undefined,signal);
        }catch(error){
          signal?.throwIfAborted();
          if(nativeTiming)throw new OriginalNativeMediaError('ORIGINAL_NATIVE_RENDER_FAILED','原生音画本地合成未完成；原镜头已保留，不会自动重新付费生成',
            {...nativeTiming,shotIndex:shot.index,timingPolicy:nativeTiming.policy,stage:'segment-encode',localFailure:error instanceof Error?error.message.slice(-600):'unknown'});
          throw error;
        }
      });
      // Do not silently change the planned frame clock if the encoder produced too few frames.
      const renderedSegment=await inspect(join(dir,`segment-${index}.mp4`),true);
      const sampleCount=videoFrames*(ORIGINAL_AUDIO_RATE/ORIGINAL_FRAME_RATE);
      if(Math.abs(renderedSegment.duration-duration)>0.002)throw new OriginalAssemblyError('分段画面时长与帧时间线不一致');
      if(!input.nativeAudio)await run(['-v','error','-y','-protocol_whitelist','file,pipe','-i',`voice-${index}.wav`,'-map','0:a:0','-vn',
        '-af',`${audioFilter},aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo,apad=whole_len=${sampleCount},atrim=end_sample=${sampleCount},asetpts=N/SR/TB`,
        '-c:a','pcm_s16le','-ar','48000','-ac','2','-f','s16le',`audio-${index}.pcm`]);
      let audioPath=join(dir,`audio-${index}.pcm`);
      if(!input.nativeAudio&&options?.soundEffects&&index>0){
        await run(['-v','error','-y','-f','s16le','-ar','48000','-ac','2','-i',`audio-${index}.pcm`,
          '-f','lavfi','-i','anoisesrc=color=pink:amplitude=0.12:sample_rate=48000:duration=0.18:seed=17,afade=t=in:d=0.035,afade=t=out:st=0.04:d=0.14',
          '-filter_complex','[0:a][1:a]amix=inputs=2:duration=first:normalize=0,alimiter=level=false,atrim=end_sample='+sampleCount,
          '-c:a','pcm_s16le','-ar','48000','-ac','2','-f','s16le','effect-'+index+'.pcm']);
        audioPath=join(dir,'effect-'+index+'.pcm');
      }
      audioSegments.push({path:audioPath,sampleCount});
      await input.onStepCompleted?.('segment');
      timeline.push({...shot,...timing,providerJobId:clip.providerJobId,generatedAssetId:clip.generatedAssetId,providerDurationSeconds,...(nativeTiming?{nativeTiming}:{}),...(nativeTextInspection?{nativeTextInspection}:{}),...(nativeTranscript?{nativeTranscript}:{}),...(nativeWarnings.length?{nativeWarnings}:{}),...(savedCaptions?{savedCaptions}:{}),...(clip.boundaryFrames?{boundaryFrames:clip.boundaryFrames}:{}),...(clip.continuation?{continuation:clip.continuation}:{})});cursorFrame=timing.frameTiming.endFrame;await input.onProgress?.();
    }
    await input.onStage?.('按画面采样对齐音轨');
    const mediaDuration=input.nativeAudio&&timingVersion>=2?mediaDurationReceipt(totalRequestedSeconds,cursorFrame/ORIGINAL_FRAME_RATE,input.nativeAudio.exactDuration??(options?.timingMode==='strict'),undefined,timingVersion as 2|3,input.shots.length):undefined;
    const audioPlan=await assembleOriginalAudio({mediaDuration,segments:audioSegments,outputPath:join(dir,'audio.pcm'),onProgress:input.onProgress});
    await input.onStage?.('无损拼接画面并统一编码音轨');
    await writeFile(join(dir,'segments.txt'),timeline.map((_,i)=>`file 'segment-${i}.mp4'`).join('\n'));
    await run(['-v','error','-y','-f','concat','-safe','1','-i','segments.txt','-f','s16le','-ar','48000','-ac','2','-i','audio.pcm',
      '-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-ar','48000','-ac','2','-movie_timescale','48000','-movflags','+faststart','output.mp4']);
    await input.onStage?.('校验成片音画与时长');
    const final=await inspect(join(dir,'output.mp4'),true);
    if(!final.streams.some(s=>s.codec_type==='video')||!final.streams.some(s=>s.codec_type==='audio')||Math.abs(final.duration-cursorFrame/ORIGINAL_FRAME_RATE)>1)throw new Error('原创成片音画轨道或时长校验失败');
    await input.onStage?.('逐帧校验拼接完整性与接缝时间线');
    const assemblyIntegrity=await verifyOriginalAssembly({mediaDuration,segments:timeline.map((item,index)=>({path:join(dir,`segment-${index}.mp4`),durationSeconds:(item.frameTiming.endFrame-item.frameTiming.startFrame)/ORIGINAL_FRAME_RATE})),outputPath:join(dir,'output.mp4'),width:w,height:h,onProgress:input.onProgress});
    if(audioPlan.sampleCount!==assemblyIntegrity.frameCount*(ORIGINAL_AUDIO_RATE/24))throw new OriginalAudioError('音频总采样数与成片实际帧数不一致');
    await input.onStage?.('校验音轨采样与音画对齐');
    const audioIntegrity=await verifyOriginalAudio({mediaDuration,path:join(dir,'output.mp4'),plan:audioPlan,onProgress:input.onProgress});
    await input.onStage?.('提取成片封面');
    await run(['-v','error','-y','-i','output.mp4','-frames:v','1','poster.png']);
    const buffer=await readFile(join(dir,'output.mp4'));
    return{...(input.nativeAudio&&timingVersion>=2?{mediaDuration:mediaDurationReceipt(totalRequestedSeconds,cursorFrame/ORIGINAL_FRAME_RATE,input.nativeAudio.exactDuration??(options?.timingMode==='strict'),final.duration,timingVersion as 2|3,input.shots.length)}:{}),buffer,mimeType:'video/mp4',byteSize:buffer.length,width:w,height:h,durationSeconds:final.duration,poster:await readFile(join(dir,'poster.png')),kind:'video',timeline,subtitleTiming:input.nativeAudio?'saved-text':'sentence-estimated',voice:input.nativeAudio?'model-native':voiced?input.speech!.voice:'',speechModel:input.nativeAudio?input.nativeAudio.model:voiced?input.speech!.speechModel:'',...(input.nativeAudio?{audioSource:'model-native' as const,nativeScriptValidation:voiced?(timeline.some(item=>item.nativeWarnings?.some(w=>w.stage==='transcription'))?'warning' as const:timeline.some(item=>item.nativeTranscript?.humanReview)?'human-approved' as const:'passed' as const):'not-requested' as const}:{}),assemblyIntegrity:{...assemblyIntegrity,sourceSha256:createHash('sha256').update(buffer).digest('hex')},audioIntegrity};
  }finally{await rm(dir,{recursive:true,force:true});}
}
