export type EditableDirectorPlan={version:1;purpose:string;durationSeconds:number;subject:string;setting:string;productEvidenceRefs:number[];
  openingState:string;actionBeats:{start:number;end:number;action:string;endState:string}[];
  cameraPlan:{framing:'wide'|'medium'|'close-up'|'macro';movement:'static'|'push-in'|'pull-out'|'pan-left'|'pan-right'|'tilt-up'|'tilt-down'|'orbit'|'track';speed:'static'|'slow'|'moderate'|'fast';target:string};
  endingState:string;performance:string;voiceover:string;delivery:{emotion:string;emphasis:string[];pauseAfter:string[]};
  soundDesign:{music:string;effects:string[]};editPlan:{transition:'cut';caption:string};continuityGroup:string};

export function canProjectDirectorPlan(value:unknown):value is EditableDirectorPlan {
  try { projectEditedDirectorPlan(value as EditableDirectorPlan);return true; } catch { return false; }
}

/** This browser projection is checked against the server compiler in a contract test. */
export function projectEditedDirectorPlan(value:EditableDirectorPlan){
  const text=(s:string)=>s.trim(),list=(items:string[])=>items.map(text).filter(Boolean);
  const plan:EditableDirectorPlan={version:1,purpose:text(value.purpose),durationSeconds:value.durationSeconds,subject:text(value.subject),setting:text(value.setting),
    productEvidenceRefs:[...new Set(value.productEvidenceRefs)],openingState:text(value.openingState),actionBeats:value.actionBeats.map(beat=>({...beat,action:text(beat.action),endState:text(beat.endState)})),
    cameraPlan:{...value.cameraPlan,target:text(value.cameraPlan.target)},endingState:text(value.endingState),performance:text(value.performance),voiceover:text(value.voiceover),
    delivery:{emotion:text(value.delivery.emotion),emphasis:list(value.delivery.emphasis),pauseAfter:list(value.delivery.pauseAfter)},
    soundDesign:{music:text(value.soundDesign.music),effects:list(value.soundDesign.effects)},editPlan:{transition:'cut',caption:text(value.editPlan.caption)},continuityGroup:text(value.continuityGroup)};
  return {shotPlan:plan,durationSeconds:plan.durationSeconds,visual:[plan.subject,plan.setting,'开场：'+plan.openingState,'结束：'+plan.endingState].join('；'),
    videoPrompt:JSON.stringify(plan),voiceover:plan.voiceover,subtitle:plan.editPlan.caption,factIds:plan.productEvidenceRefs,
    camera:[plan.cameraPlan.framing,plan.cameraPlan.movement,plan.cameraPlan.speed,plan.cameraPlan.target].join(' / '),
    action:plan.actionBeats.map(beat=>beat.start+'-'+beat.end+'s '+beat.action).join('；'),performance:plan.performance,
    delivery:[plan.delivery.emotion,...plan.delivery.emphasis.map(s=>'重音：'+s),...plan.delivery.pauseAfter.map(s=>'停顿于：'+s)].join('；'),
    music:plan.soundDesign.music,soundEffect:plan.soundDesign.effects.join('；'),transition:'cut'};
}

export function compileEditedStoryboard<T extends {shots?:Array<{shotPlan?:EditableDirectorPlan}>;variants?:T[]}>(value:T):T{
  return {...value,...(value.variants?{variants:value.variants.map(item=>compileEditedStoryboard(item))}:{}),
    ...(value.shots?{shots:value.shots.map(shot=>shot.shotPlan?{...shot,...projectEditedDirectorPlan(shot.shotPlan)}:shot)}:{})};
}

export function compileEditableDraft<T extends {shots?:Array<{shotPlan?:EditableDirectorPlan}>;variants?:T[]}>(value:T):T {
  return {...value,...(value.variants?{variants:value.variants.map(item=>compileEditableDraft(item))}:{}),
    ...(value.shots?{shots:value.shots.map(shot=>canProjectDirectorPlan(shot.shotPlan)?{...shot,...projectEditedDirectorPlan(shot.shotPlan)}:shot)}:{})};
}
