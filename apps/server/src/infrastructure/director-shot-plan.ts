import { createHash } from 'node:crypto';
import { MAX_SUPPORTED_VIDEO_CLIP_SECONDS } from './ai-providers/seedance-capabilities.js';

export type DirectorShotPlan={version:1;purpose:string;durationSeconds:number;subject:string;setting:string;productEvidenceRefs:number[];
  openingState:string;actionBeats:{start:number;end:number;action:string;endState:string}[];
  cameraPlan:{framing:'wide'|'medium'|'close-up'|'macro';movement:'static'|'push-in'|'pull-out'|'pan-left'|'pan-right'|'tilt-up'|'tilt-down'|'orbit'|'track';speed:'static'|'slow'|'moderate'|'fast';target:string};
  endingState:string;performance:string;voiceover:string;delivery:{emotion:string;emphasis:string[];pauseAfter:string[]};
  soundDesign:{music:string;effects:string[]};editPlan:{transition:'cut';caption:string};continuityGroup:string};

export class DirectorShotPlanError extends Error {
  readonly code='SHOT_EXECUTION_UNSUPPORTED';
}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const timelineTolerance=.001;
function timelineSeconds(value:unknown):number {
  if(typeof value==='number')return value;
  if(typeof value!=='string')return NaN;
  const text=value.trim();
  if(/^\d+(?:\.\d+)?$/.test(text))return Number(text);
  if(!/^\d+:\d{2}(?:\:\d{2})?(?:\.\d+)?$/.test(text))return NaN;
  const parts=text.split(':').map(Number);
  if(parts.slice(1).some(part=>part>=60))return NaN;
  return parts.reduce((seconds,part)=>seconds*60+part,0);
}
export function validateDirectorShotPlan(value:unknown,factCount:number,segmentStartSeconds=0):DirectorShotPlan {
  const fail=(field:string):never=>{throw new DirectorShotPlanError('结构化分镜字段无效或尚未支持：'+field+'；未静默丢弃后提交视频');};
  const text=(v:unknown,field:string,max:number,empty=false)=>typeof v==='string'&&v.length<=max&&(empty||v.trim())?v.trim():fail(field);
  const list=(v:unknown,field:string,maxItems:number,maxText:number)=>Array.isArray(v)&&v.length<=maxItems?v.map(item=>text(item,field,maxText)):fail(field);
  const choice=<T extends string>(v:unknown,field:string,values:readonly T[]):T=>typeof v==='string'&&values.includes(v as T)?v as T:fail(field);
  if(!record(value))return fail('shotPlan（须为非空对象）');
  if(value.version!==1)return fail('shotPlan.version（须为整数1）');
  if(!Number.isInteger(value.durationSeconds)||Number(value.durationSeconds)<1||Number(value.durationSeconds)>MAX_SUPPORTED_VIDEO_CLIP_SECONDS)return fail('shotPlan.durationSeconds（须为模型支持的整数秒）');
  const allowed=['version','purpose','durationSeconds','subject','setting','productEvidenceRefs','openingState','actionBeats','cameraPlan','endingState','performance','voiceover','delivery','soundDesign','editPlan','continuityGroup'];
  if(Object.keys(value).some(key=>!allowed.includes(key)))return fail('unknown-directive');
  if(!Array.isArray(value.productEvidenceRefs)||value.productEvidenceRefs.some(id=>!Number.isInteger(id)||Number(id)<1||Number(id)>factCount))return fail('productEvidenceRefs');
  if(!Array.isArray(value.actionBeats)||!value.actionBeats.length)return fail('actionBeats');
  const duration=Number(value.durationSeconds);
  const first=value.actionBeats[0],last=value.actionBeats.at(-1);
  // Only a known clip boundary can authorize conversion from film-global to clip-local time.
  const offset=Number.isFinite(segmentStartSeconds)&&segmentStartSeconds>timelineTolerance&&record(first)&&record(last)
    &&Math.abs(timelineSeconds(first.start)-segmentStartSeconds)<=timelineTolerance
    &&Math.abs(timelineSeconds(last.end)-(segmentStartSeconds+duration))<=timelineTolerance?segmentStartSeconds:0;
  let cursor=0;
  const actionBeats=value.actionBeats.map((beat,index)=>{
    if(record(beat)&&Object.keys(beat).some(key=>!['start','end','action','endState'].includes(key)))return fail('actionBeats.unknown-directive');
    if(!record(beat))return fail(`actionBeats.timeline：第 ${index+1} 个片内节拍须为对象`);
    const start=timelineSeconds(beat.start)-offset,end=timelineSeconds(beat.end)-offset;
    if(!Number.isFinite(start)||!Number.isFinite(end))return fail(`actionBeats.timeline：第 ${index+1} 个片内节拍的 start/end 须为秒数或 MM:SS / HH:MM:SS 时间码`);
    if(Math.abs(start-cursor)>timelineTolerance||end<=start||end<=cursor||end>duration+timelineTolerance)
      return fail(`actionBeats.timeline：第 ${index+1} 个片内节拍为 ${start}-${end} 秒，应从 ${cursor} 秒连续衔接且结束不超过 ${duration} 秒；片内快剪不受单次生成最短时长限制`);
    const snappedEnd=Math.abs(end-duration)<=timelineTolerance?duration:end;
    const normalized={start:cursor,end:snappedEnd,action:text(beat.action,'action',80),endState:text(beat.endState,'endState',80)};
    cursor=snappedEnd;return normalized;
  });
  if(Math.abs(cursor-duration)>timelineTolerance)return fail(`actionBeats.coverage：片内节拍只覆盖到 ${cursor} 秒，须连续覆盖本次生成的 0-${duration} 秒`);
  const camera=value.cameraPlan,delivery=value.delivery,sound=value.soundDesign,edit=value.editPlan;
  if(!record(camera)||!record(delivery)||!record(sound)||!record(edit))return fail('cameraPlan/delivery/soundDesign/editPlan');
  for(const [object,keys] of [[camera,['framing','movement','speed','target']],[delivery,['emotion','emphasis','pauseAfter']],[sound,['music','effects']]] as const)
    if(Object.keys(object).some(key=>!(keys as readonly string[]).includes(key)))return fail('unknown-directive');
  const movement=choice(camera.movement,'cameraPlan.movement',['static','push-in','pull-out','pan-left','pan-right','tilt-up','tilt-down','orbit','track'] as const);
  const speed=choice(camera.speed,'cameraPlan.speed',['static','slow','moderate','fast'] as const);
  if((movement==='static')!==(speed==='static'))return fail('cameraPlan.speed');
  // Only a hard cut is implemented by the current assembly pipeline.
  if(Object.keys(edit).some(key=>!['transition','caption'].includes(key)))return fail('editPlan');
  return {version:1,purpose:text(value.purpose,'purpose',150),durationSeconds:Number(value.durationSeconds),subject:text(value.subject,'subject',400),setting:text(value.setting,'setting',400),
    productEvidenceRefs:[...new Set(value.productEvidenceRefs as number[])],openingState:text(value.openingState,'openingState',300),actionBeats,
    cameraPlan:{framing:choice(camera.framing,'cameraPlan.framing',['wide','medium','close-up','macro'] as const),movement,speed,target:text(camera.target,'cameraPlan.target',200)},
    endingState:text(value.endingState,'endingState',300),performance:text(value.performance,'performance',400),voiceover:text(value.voiceover,'voiceover',180,true),
    delivery:{emotion:text(delivery.emotion,'delivery.emotion',80),emphasis:list(delivery.emphasis,'delivery.emphasis',6,25),pauseAfter:list(delivery.pauseAfter,'delivery.pauseAfter',6,25)},
    soundDesign:{music:text(sound.music,'soundDesign.music',400,true),effects:list(sound.effects,'soundDesign.effects',4,80)},
    editPlan:{transition:choice(edit.transition,'editPlan.transition',['cut'] as const),caption:text(edit.caption,'editPlan.caption',180,true)},continuityGroup:text(value.continuityGroup,'continuityGroup',80)};
}

export function compileDirectorShotPlan(value:unknown,facts:string[],segmentStartSeconds=0) {
  const plan=validateDirectorShotPlan(value,facts.length,segmentStartSeconds);
  const visual=[plan.subject,plan.setting,'开场：'+plan.openingState,'结束：'+plan.endingState].join('；');
  const projection={durationSeconds:plan.durationSeconds,visual,videoPrompt:JSON.stringify(plan),voiceover:plan.voiceover,
    sellingPoint:plan.productEvidenceRefs.map(id=>facts[id-1]).join('；'),factIds:plan.productEvidenceRefs,
    camera:[plan.cameraPlan.framing,plan.cameraPlan.movement,plan.cameraPlan.speed,plan.cameraPlan.target].join(' / '),
    action:plan.actionBeats.map(beat=>beat.start+'-'+beat.end+'s '+beat.action).join('；'),performance:plan.performance,
    delivery:[plan.delivery.emotion,...plan.delivery.emphasis.map(text=>'重音：'+text),...plan.delivery.pauseAfter.map(text=>'停顿于：'+text)].join('；'),
    music:plan.soundDesign.music,soundEffect:plan.soundDesign.effects.join('；'),transition:'cut',subtitle:plan.editPlan.caption};
  const mapping=[['purpose','directorPlan.purpose'],['durationSeconds','durationSeconds'],['subject','visual'],['setting','visual'],['openingState','directorPlan.openingState'],
    ['actionBeats','directorPlan.actionBeats'],['cameraPlan','directorPlan.cameraPlan'],['endingState','directorPlan.endingState'],['performance','performance'],
    ['voiceover','audio.spokenScript'],['delivery','audio.performanceDirection'],['soundDesign','audio'],['productEvidenceRefs','product.facts'],
    ['editPlan','post-production.cut-and-captions'],['continuityGroup','directorPlan.continuityGroup']].map(([source,target])=>({source,target}));
  const manifest={version:1,planSha256:createHash('sha256').update(JSON.stringify(plan)).digest('hex'),mapping,unsupported:[] as string[],
    promises:{continuousMotionGuaranteed:false,characterIdentityGuaranteed:false,transition:'cut-only'}};
  return {plan,projection,manifest,hash:createHash('sha256').update(JSON.stringify({plan,manifest})).digest('hex')};
}
