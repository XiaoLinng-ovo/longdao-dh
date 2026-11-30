import { createHash } from 'node:crypto';
import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import type { AiProvider, AiGenerateInput, AiGenerateResult } from '../infrastructure/ai-providers/types.js';
import { buildPromptParameters } from '../infrastructure/ai-providers/prompt-builder.js';
import { planReferenceVisuals } from '../infrastructure/reference-visual-policy.js';
import { normalizeReferenceGuidance } from '../infrastructure/reference-guidance.js';
import { extractStructuredOutput, isRecordLike } from '../workers/generation-output.js';
import { beginReferenceRun, claimReferenceChunk, finishReferenceChunk } from './reference-analysis-runtime.js';
import { collectReferenceNarrative } from './reference-narrative-runtime.js';
import { planAdaptiveReferenceVisuals,validateReferenceSceneSurvey } from '../infrastructure/reference-scene-survey.js';
import { referenceSubtitleContext } from '../infrastructure/reference-subtitle-evidence.js';
import {executeReferenceModel} from './reference-model-journal.js';
import {referenceReviewFingerprint,referenceReviewCanonicalJson} from './reference-review-journal.js';
import {planMotionReferenceVisuals,validateReferenceMotionSurvey} from '../infrastructure/reference-motion-survey.js';
import {validateReferenceFrameSampling} from '../infrastructure/video-frames.js';
import {referenceObservationFrames,validateReferenceObservations,type ReferenceObservationFrame} from '../infrastructure/reference-visual-observations.js';
import {validateReferenceVideoPolicy} from '../infrastructure/reference-video-policy.js';
import {createReferenceVideoSource,validateReferenceVideoEvidence} from '../infrastructure/reference-video-media.js';
import {withMediaTaskProgress} from '../infrastructure/media-task-progress.js';

export function validateVisualWindow(value: unknown, start: number, end: number, observationFrames?:ReferenceObservationFrame[]) {
  if(observationFrames&&(!isRecordLike(value)||!Array.isArray(value.shots)||value.shots.length>16))throw new HttpError(409,'REFERENCE_OBSERVATION_EVIDENCE_INVALID');
  const output = normalizeReferenceGuidance(value, end);
  const analysis = output.referenceAnalysis as Record<string,unknown>;
  if (analysis.status !== 'available') throw new HttpError(409,'REFERENCE_WINDOW_INSUFFICIENT','画面窗口理解缺少叙事或镜头依据');
  const shots = output.shots as Record<string,unknown>[];
  let covered = start;
  for (const shot of [...shots].sort((a,b)=>Number(a.sourceStartSeconds)-Number(b.sourceStartSeconds))) {
    const from=shot.sourceStartSeconds,to=shot.sourceEndSeconds;
    if(typeof from!=='number'||typeof to!=='number'||from<start||to>end||from>covered+.5)
      throw new HttpError(409,'REFERENCE_WINDOW_TIMELINE_INVALID','画面窗口时间轴缺失或越界');
    covered=Math.max(covered,to);
  }
  if(!shots.length||covered<end-.5)throw new HttpError(409,'REFERENCE_WINDOW_TIMELINE_INVALID','画面窗口未覆盖完整时段');
  if(observationFrames)output.shots=validateReferenceObservations(shots,observationFrames);
  return output;
}

export async function collectWindowedUnderstanding(input: { provider:AiProvider; generation:AiGenerateInput; evidence:Record<string,unknown>;
  frames:{timestampSeconds:number;dataUrl:string}[]; sourceBytes:Buffer; configurationFingerprint?:string;
  onProgress?:(value:{completed:number;total:number;runId:string;phase?:'fusion'})=>Promise<void> }):Promise<AiGenerateResult> {
  const {generation,evidence}=input;
  const {systemPrompt:_system,userPrompt:_user,messages:_messages,...baseParameters}=generation.parameters;
  const duration=Number(evidence.durationSeconds);
  const videoPolicy=generation.parameters.referenceNativeVideoVersion===1?validateReferenceVideoPolicy(generation.parameters.referenceVideoSemanticPolicy):undefined;
  if(videoPolicy&&(videoPolicy.workspaceId!==generation.workspaceId||generation.parameters.referenceModelJournalVersion!==1))throw new HttpError(409,'REFERENCE_VIDEO_POLICY_INVALID');
  const nativeSourceSha256=videoPolicy?createHash('sha256').update(input.sourceBytes).digest('hex'):undefined;
  const survey=generation.parameters.referenceSamplingVersion===2?validateReferenceSceneSurvey(evidence.sceneSurvey,duration,createHash('sha256').update(input.sourceBytes).digest('hex')):null;
  const frameSampling=evidence.frameSampling!==undefined?validateReferenceFrameSampling(evidence.frameSampling,createHash('sha256').update(input.sourceBytes).digest('hex')):undefined;
  if(frameSampling&&!survey)throw new HttpError(409,'REFERENCE_FRAME_SAMPLING_POLICY_REQUIRED');
  const motion=generation.parameters.referenceMotionVersion===1?validateReferenceMotionSurvey(evidence.motionSurvey,duration,createHash('sha256').update(input.sourceBytes).digest('hex')):null;
  if(motion&&!survey)throw new HttpError(409,'REFERENCE_MOTION_SCENES_REQUIRED');
  const windows=motion?planMotionReferenceVisuals(duration,survey!.boundaries,motion):survey?planAdaptiveReferenceVisuals(duration,survey.boundaries):planReferenceVisuals(duration);
  if(generation.parameters.referenceObservationVersion===1){
    const expected=windows.flatMap(window=>window.timestamps);
    if(input.frames.length!==expected.length||input.frames.some((frame,index)=>frame.timestampSeconds!==expected[index]))throw new HttpError(409,'REFERENCE_WINDOW_FRAMES_MISSING');
  }
  const observationFrames=generation.parameters.referenceObservationVersion===1?await referenceObservationFrames(input.frames):undefined;
  const existing=(await query<{binding:string}>('SELECT binding FROM reference_analysis_runs WHERE task_id=$1 AND workspace_id=$2',[generation.taskId,generation.workspaceId]))?.rows[0];
  const binding=existing?.binding??createHash('sha256').update(input.sourceBytes).update(':visual-pipeline-3-policy-1').digest('hex');
  const run=await beginReferenceRun(generation.taskId,generation.workspaceId,binding,duration);
  const fingerprintData=[generation.provider,generation.model,generation.promptVersion,input.configurationFingerprint??'',evidence.transcript??null,...(survey?[survey,windows]:[]),...(generation.parameters.referenceSubtitleVersion===1?[evidence.subtitleEvidence??null]:[]),...(motion?[motion]:[]),...(frameSampling?[frameSampling]:[]),...(observationFrames?[{referenceObservationVersion:1,frames:observationFrames}]:[])];
  if(videoPolicy)fingerprintData.push({referenceNativeVideoVersion:1,policy:videoPolicy});
  const fingerprint=createHash('sha256').update(input.sourceBytes).update(generation.parameters.referenceModelJournalVersion===1?referenceReviewCanonicalJson(fingerprintData):JSON.stringify(fingerprintData)).digest('hex');
  const localMotion=(start:number,end:number)=>motion?{method:motion.method,sampleRate:motion.sampleRate,measurementSize:motion.measurementSize,bins:motion.bins.filter(bin=>bin.start<end&&bin.end>start),limitations:['局部像素运动量不是运镜、商品动作或表演语义；低纹理与切镜附近不可靠；采样间更快动作仍可能遗漏。']}:undefined;
  const outputs:Record<string,unknown>[]=[];
  let cost=0,currency:string|undefined;
  let videoSource:Awaited<ReturnType<typeof createReferenceVideoSource>>|undefined;
  const mediaProgress=()=>input.onProgress?.({completed:outputs.length,total:windows.length,runId:run.id})??Promise.resolve();
  try {
  for(const window of windows) {
    const frames=input.frames.filter(frame=>frame.timestampSeconds>=window.start&&frame.timestampSeconds<window.end);
    if(frames.length!==window.timestamps.length||frames.some((frame,i)=>frame.timestampSeconds!==window.timestamps[i]))
      throw new HttpError(409,'REFERENCE_WINDOW_FRAMES_MISSING','画面窗口缺少连续采样证据');
    const localObservations=observationFrames?.filter(frame=>frame.timestampSeconds>=window.start&&frame.timestampSeconds<window.end);
    const chunk=await claimReferenceChunk(run,window,'visual',false,false,generation.parameters.referenceModelJournalVersion===1);
    if(chunk.reused) {
      const saved=chunk.result as unknown;
      if(!isRecordLike(saved)||saved.fingerprint!==fingerprint)throw new HttpError(409,'ANALYSIS_BINDING_CHANGED','画面模型或参考口播变化，已保留旧窗口结果');
      if(videoPolicy)validateReferenceVideoEvidence(isRecordLike(saved.output)?saved.output.videoSemanticEvidence:undefined,videoPolicy,nativeSourceSha256!,window.start,window.end);
      outputs.push(validateVisualWindow(saved.output,window.start,window.end,localObservations));
      if(typeof saved.cost==='number') {
        if(currency&&currency!==saved.currency)throw new HttpError(409,'ANALYSIS_COST_CURRENCY_CONFLICT');
        cost+=saved.cost;currency=typeof saved.currency==='string'?saved.currency:undefined;
      }
    } else {
      let submitted=false,returned=false;
      try {
        const transcript=isRecordLike(evidence.transcript)&&Array.isArray(evidence.transcript.segments)?{
          segments:evidence.transcript.segments.filter(s=>isRecordLike(s)&&Number(s.start)<window.end&&Number(s.end)>window.start),
        }:undefined;
        const parameters={...baseParameters,visualFrames:frames,analysisEvidence:{analysisBasis:'video-frames',durationSeconds:duration,
          videoId:evidence.videoId,inputAssetId:evidence.inputAssetId,audioAnalyzed:evidence.audioAnalyzed,
          frames:frames.map(frame=>({timestampSeconds:frame.timestampSeconds})),transcript,referenceCoverage:evidence.referenceCoverage,
          ...(frameSampling?{frameSampling,samplingLimitation:'本地8fps展示时间采样代理，重复保持原帧而不插值生成动作；时间量化误差至多0.25秒。不同采样时刻可能是同一原始画面，不得据此声称独立动作或运镜证据。'}:{}),
          ...(generation.parameters.referenceSubtitleVersion===1?{subtitleEvidence:referenceSubtitleContext(evidence.subtitleEvidence,duration,window.start,window.end)}:{}),
          ...(survey?{sceneChanges:{method:survey.method,boundaries:survey.boundaries.filter(cut=>cut.time>=window.start&&cut.time<window.end),instruction:'像素场景变化只用于定位采样，不是相机运动或商品动作结论；密集切换可能仍有未采样镜头。'}}:{})},
          reviewRequirement:'只分析当前窗口 '+window.start+' 至 '+window.end+' 秒；所有时间使用原片绝对秒数。shots 的叙事时间轴须覆盖这个窗口，未采样区间标注未观察，不能称为连续动态证据。相邻帧仅支持局部变化推断；运镜、动作、表演、字幕观察分别写入 camera、action、performance、observedSubtitle，并附 evidenceTimestamps；看不清须明确不确定。'};
        let videoSemanticEvidence;
        if(videoPolicy) {
          if(!videoSource)videoSource=await withMediaTaskProgress(mediaProgress,signal=>createReferenceVideoSource(input.sourceBytes,videoPolicy,signal));
          const clip=await withMediaTaskProgress(mediaProgress,signal=>videoSource!.clip(window.start,window.end,signal));
          const {dataUrl:_dataUrl,...descriptor}=clip;videoSemanticEvidence=descriptor;
          Object.assign(parameters,{videoSemanticClip:clip,reviewRequirement:'分析当前无声视频代理，覆盖原片 '+window.start+' 至 '+window.end+
            ' 秒。代理内从0计时，输出时间全部加窗口起点转为原片绝对秒数。结合代理中主体动作、动作完成状态、相机/主体运动区别、运镜方向和速度、表演及卖点推进，不只列静态物件。'+
            '输入代理8fps，请求供应商按2fps观察，可能漏掉快速动作，不得声称逐帧连续运动已验证。无声代理不能分析语气或音乐；口播仅使用另附原音转写。'+
            '时间轴覆盖窗口，未观察细节必须标不确定。visualObservations仍按所给锚点图引用evidenceTimestamps，不能杜撰额外图片或将视频中推断标成静帧直接证据。'});
          Object.assign(parameters.analysisEvidence,{videoSemanticEvidence});
        }
        submitted=true;
        if(motion)Object.assign(parameters.analysisEvidence,{motionMeasurements:localMotion(window.start,window.end)});
        const request={...generation,parameters:{...buildPromptParameters({...generation,parameters},parameters),...(generation.parameters.referenceModelJournalVersion===1?{referenceModelRequestJournalVersion:1}:{})}};
        const operation=()=>input.provider.generate(request);
        const result=generation.parameters.referenceModelJournalVersion===1?await executeReferenceModel({workspaceId:generation.workspaceId,taskId:generation.taskId,slot:window.key,binding:referenceReviewFingerprint({fingerprint,request})},operation):await operation();
        returned=true;
        if(result.status!=='succeeded') {
          const code=isRecordLike(result.metadata)&&typeof result.metadata.errorCode==='string'?result.metadata.errorCode:'REFERENCE_WINDOW_FAILED';
          throw new HttpError(409,code,'画面窗口理解失败，已保留完成的窗口');
        }
        const output={...validateVisualWindow(extractStructuredOutput({outputReferences:result.outputReferences??null}),window.start,window.end,localObservations),
          ...(videoSemanticEvidence?{videoSemanticEvidence}:{}),...(motion?{motionMeasurements:localMotion(window.start,window.end)}:{})};
        if(result.costAmountNumber!==undefined&&currency&&currency!==result.costCurrency)throw new HttpError(409,'ANALYSIS_COST_CURRENCY_CONFLICT');
        await finishReferenceChunk(run,chunk.id,{fingerprint,output,cost:result.costAmountNumber,currency:result.costCurrency});outputs.push(output);
        if(result.costAmountNumber!==undefined) {cost+=result.costAmountNumber;currency=result.costCurrency;}
      } catch(error) {
        const code=error&&typeof error==='object'&&'code'in error?String(error.code):'REFERENCE_WINDOW_FAILED';
        if(['GENERATION_EXECUTION_REPLACED','TASK_ENTERPRISE_ACCESS_REVOKED','REFERENCE_MODEL_LEASE_LOST','ANALYSIS_LEASE_LOST'].includes(code))throw error;
        // A lost response can still be executing upstream. Never infer safe retry from elapsed time.
        const unknown=submitted&&(!returned||/TIMEOUT|NETWORK|CONNECTION|EMPTY_CONTENT|EXECUTION_UNKNOWN/.test(code));
        await finishReferenceChunk(run,chunk.id,null,code,unknown);throw error;
      }
    }
    await input.onProgress?.({completed:outputs.length,total:windows.length,runId:run.id});
  }
  } finally {await videoSource?.close();}
  const text=(key:string)=>outputs.map((output,i)=>'['+windows[i].start+'-'+windows[i].end+'s] '+String(output[key]??'')).join('\n');
  const narrative=generation.parameters.understandingVersion===1?await collectReferenceNarrative({run,provider:input.provider,generation,binding:fingerprint,
    onProgress:(completed,total)=>input.onProgress?.({completed,total,runId:run.id,phase:'fusion'})??Promise.resolve(),
    windows:outputs.map((output,i)=>({id:'window-'+(i+1),start:windows[i].start,end:windows[i].end,output,
      ...(isRecordLike(evidence.transcript)&&Array.isArray(evidence.transcript.segments)?{transcriptSegments:evidence.transcript.segments.filter(s=>isRecordLike(s)&&Number(s.start)<windows[i].end&&Number(s.end)>windows[i].start)}:{})}))}):null;
  if(narrative?.currency) {
    if(currency&&currency!==narrative.currency)throw new HttpError(409,'ANALYSIS_COST_CURRENCY_CONFLICT');
    currency=narrative.currency;cost+=narrative.cost;
  }
  const methods=outputs.map(output=>output.creativeMethod).filter(isRecordLike);
  const structured={scene:narrative?.output.summary??text('scene'),person:text('person'),product:text('product'),mood:text('mood'),hook:outputs[0]?.hook,
    audience:outputs[0]?.audience,direction:text('direction'),reason:text('reason'),
    shots:outputs.flatMap(output=>output.shots as Record<string,unknown>[]).map((shot,i)=>({...shot,index:i+1})),
    logicSteps:outputs.flatMap(output=>Array.isArray(output.logicSteps)?output.logicSteps:[]),
    creativeMethod:{hookPattern:methods[0]?.hookPattern,pacing:methods.map(m=>m.pacing).join('\n'),
      demonstration:methods.map(m=>m.demonstration).join('\n'),conversion:methods.at(-1)?.conversion,
      reusableTechniques:[...new Set(methods.flatMap(m=>Array.isArray(m.reusableTechniques)?m.reusableTechniques:[]))],
      avoidCopying:[...new Set(methods.flatMap(m=>Array.isArray(m.avoidCopying)?m.avoidCopying:[]))]},
    ...(narrative?{narrativeUnderstanding:narrative.output,logicSteps:narrative.output.stages.map(stage=>({title:stage.title,timeRange:stage.start+'-'+stage.end+'s',description:stage.description,evidenceRefs:stage.evidenceRefs})),creativeMethod:narrative.output.creativeMethod}:{}),
    ...(observationFrames?{visualObservationEvidence:{version:1,frameIdentity:'decoded-rgb-64x64-sha256',frames:observationFrames,continuousMotionObserved:false}}:{}),
    visualCoverage:{version:motion?3:survey?2:1,runId:run.id,mode:videoPolicy?'windowed-native-video-and-frame-anchors':motion?'windowed-motion-and-scene-samples':survey?'windowed-scene-adaptive-samples':'windowed-consecutive-samples',continuousMotionObserved:false,
      ...(videoPolicy?{videoInputVersion:1,nativeVideoSupplied:true,videoSemantics:{protocol:videoPolicy.protocol,proxyFps:8,requestedSupplierFps:2,audioIncluded:false,
        presentationResampled:true,sourceFramesMayRepeat:true,
        windows:outputs.map(output=>output.videoSemanticEvidence),limitations:['已发送完整时间窗口的无声视频代理；供应商实际采样和理解正确性尚需验收，不能声称逐帧/高速动作完整理解。','静帧观察仍受原锚点证据约束；低分辨率/采样代理可能丢失细节，原声由独立转写提供。']}}:{}),
      ...(observationFrames?{observationVersion:1}:{}),
      ...(frameSampling?{frameSampling}:{}),
      ...(motion?{motionMeasurements:{method:motion.method,sampleRate:motion.sampleRate,processedSeconds:motion.processedSeconds,frames:motion.frames,trackedPairs:motion.bins.reduce((sum,bin)=>sum+bin.trackedPairs,0),untrackablePairs:motion.bins.reduce((sum,bin)=>sum+bin.untrackablePairs,0),transitionPairs:motion.bins.reduce((sum,bin)=>sum+bin.transitionPairs,0),limitations:['测量覆盖全时段，但不是连续动作语义已验证；动态局部峰值指导9帧采样，不能观察未采样细节。']}}:{}),
      ...(survey?{sceneChanges:{method:survey.method,processedSeconds:survey.processedSeconds,detectedCount:survey.boundaries.length,limitations:['4fps像素场景变化检测，不能证明相机运动、商品动作或覆盖所有短暂镜头']}}:{}),
      durationSeconds:duration,windows:windows.map(w=>({start:w.start,end:w.end,timestamps:w.timestamps}))}};
  return {status:'succeeded',outputReferences:{structured},metadata:{visualWindows:windows.length,visualCoverage:structured.visualCoverage},
    ...(currency?{costAmountNumber:cost,costCurrency:currency}:{})};
}
