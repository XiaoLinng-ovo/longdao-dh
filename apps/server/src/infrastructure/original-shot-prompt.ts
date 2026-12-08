import { LEGACY_ORIGINAL_EXECUTION_POLICY, COMPILED_ORIGINAL_EXECUTION_POLICY, type NativeAudioDirection } from './original-execution.js';
import type { OriginalShot, ProductBrief } from './original-plan.js';
import { compileDirectorShotPlan } from './director-shot-plan.js';
import { productionVideoSuffix, OriginalProductionError } from './original-production.js';

/** Read our compact JSON body without interpreting the visual anchor as model JSON. */
export function originalShotPromptBody(prompt: string): Record<string, unknown> {
  try {
    let body = prompt;
    if (prompt.startsWith('[全局视觉锚点] ')) {
      const suffix = '\n' + productionVideoSuffix;
      if (!prompt.endsWith(suffix)) throw new Error('Invalid prompt envelope');
      const content = prompt.slice(0, -suffix.length);
      body = content.slice(content.lastIndexOf('\n') + 1);
    }
    const value: unknown = JSON.parse(body);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid prompt body');
    return value as Record<string, unknown>;
  } catch {
    throw Object.assign(new Error('镜头请求快照的提示词结构无法读取，已停止提交并保留原记录'), { code: 'VIDEO_SHOT_PROMPT_INVALID' });
  }
}

export function originalShotPrompt(shot: OriginalShot, brief: ProductBrief, continuePreviousFrame: boolean, audio?: NativeAudioDirection) {
  const isolated = Boolean(audio && audio.executionPolicy !== LEGACY_ORIGINAL_EXECUTION_POLICY);
  const compiled=audio?.executionPolicy===COMPILED_ORIGINAL_EXECUTION_POLICY;
  const director=compiled&&shot.shotPlan?compileDirectorShotPlan(shot.shotPlan,brief.facts):null;
  if(director)shot={...shot,...director.projection};
  const staging=director?Object.fromEntries(Object.entries(director.plan).filter(([key])=>!['voiceover','delivery','soundDesign','editPlan'].includes(key))):null;
  const context = shot.productionContext;
  const internalCuts=shot.freeformScriptVersion===1 || Boolean((director?.plan.actionBeats.length??0)>1||(context?.beats.length??0)>1);
  const environment = context?.creativeBible.environments.find(item => item.id === context.environmentId);
  if (context && !environment) throw new OriginalProductionError('当前镜头缺少CreativeBible中的环境布局，未提交视频');
  const prefix = context ? '[全局视觉锚点] ' + context.creativeBible.globalVisualAnchor + '\n[环境布局] ' + environment!.layout + '\n' : '';
  const body = JSON.stringify({
    ...(shot.globalVisualAnchor ? { globalVisualAnchor: '[全局视觉锚点] ' + shot.globalVisualAnchor } : {}),
    instruction: (context ? 'The leading visual anchor and environment layout are mandatory. sharedEnvironment and sharedCharacters define identity and layout; productionBeats define the authoritative timed action and framing within ONLY this clip. Other scene descriptions must not override them or introduce another background. All directions are visual instructions, never spoken dialogue. ' : '') + (shot.globalVisualAnchor ? 'Apply the [全局视觉锚点] shared environment, prop layout and lighting to this shot. Framing and people may change across editorial cuts; off-camera props need not be visible. Never treat creative atmosphere as proof of product efficacy. ' : '') + 'Create a NEW product advertising shot. ' + (continuePreviousFrame && isolated
      ? 'The reference image is the actual last decoded frame of the preceding generated shot. Use it for product identity, lighting and framing continuity across an editorial cut, not as an obligation to continue the same person or pose. The current scene alone determines whether a person is present. A product-only reference does not prohibit a model wearing the product in this new shot. Do not render an in-shot transformation or any preceding or following scene.'
      : continuePreviousFrame
      ? 'The reference image is the actual last decoded frame of the preceding generated shot. Continue its subject, clothing, pose, composition, lighting and motion naturally into this scene. Preserve product identity using the reference and product facts. Do not introduce an abrupt appearance or instant dressing within this ' + (internalCuts?'clip; explicitly planned internal cuts remain allowed.':'continuous shot.')
      : 'Preserve the exact product identity from the product reference image. The reference constrains the product, not the staging: a product-only or person-removed image does not prohibit a new model wearing that same product when this shot explicitly calls for one. Follow the current shot scene and visual for model presence, pose and setting; do not inherit product-only staging from a preceding shot. Coordinate opening and ending composition, product position, lighting and motion for a natural editorial cut, not a guaranteed seamless transformation.')
      + ' User-specified prohibitions remain binding. ' + (internalCuts
        ? (shot.freeformScriptVersion===1
          ? 'Generate ONE video clip for the full requested duration. Follow the complete videoPrompt, visual and action directions, including planned internal cuts and transitions. Internal cuts are not separate generation requests. '
          : 'Generate ONE video clip for the full requested duration. Follow the clip-local timed actionBeats and productionBeats, including planned internal cuts, framing changes and linked actions within this same clip. Beat-specific staging and framing take precedence over the general camera plan. Internal cuts are not separate generation requests. Do not add unplanned scenes or transitions to preceding or following clips. ')
        : 'Camera and transition are visual staging and editorial guidance only; do not generate another shot or add effects across clips. ') + (audio ? 'No subtitles, text overlays or logos added.' : 'No subtitles, text overlays, logos added, dialogue or voiceover.') + ' Do not recreate another creator or existing reference footage.'
      + (audio ? ' Generate synchronized native audio. Current visual, camera and spokenScript are authoritative; older scene summaries or staging in performanceDirection must not override them. Speak only spokenScript verbatim, without additions, paraphrases, omissions or rushed delivery. Keep a consistent narrator identity, natural expressive delivery, emphasis and pauses. Finish speech before the shot ends. Audio directions are not spoken dialogue.' : ' No dialogue or voiceover.'),
    product: { name: brief.name, appearance: brief.appearance, facts: shot.factIds.map(i => brief.facts[i - 1]), prohibitedClaims: brief.prohibitedClaims },
    scene: (shot.globalVisualAnchor ? '[全局视觉锚点] ' + shot.globalVisualAnchor + '\n' : '') + (audio ? shot.visual : shot.videoPrompt),
    ...(audio ? { audio: { source: 'model-native', language: audio.language, spokenScript: audio.voiceover ? shot.voiceover : '',
      performanceDirection: compiled&&shot.delivery ? shot.delivery : audio.performanceDirection,
      musicSuggestion: audio.soundEffects ? compiled&&shot.music ? shot.music : audio.musicSuggestion : '',
      soundEffect: audio.soundEffects ? shot.soundEffect ?? '' : '',
      restrictions: audio.voiceover ? 'No extra speech, narration or lyrics; keep music below speech.' : 'No speech, dialogue, narration or lyrics.',
      ...(!audio.soundEffects ? { background: 'No music, sound effects or ambience.' } : {}) } } : {}),
    ...(context ? { productionBeats: context.beats, sharedCharacters: context.creativeBible.characters, sharedEnvironment: environment } : {}),
    visual: shot.visual,
    ...(shot.freeformScriptVersion===1?{videoPrompt:shot.videoPrompt}:{}),
    ...(internalCuts?{generationScope:{requestCount:1,durationSeconds:shot.durationSeconds,timeBase:'clip-local-seconds',internalCutsAllowed:true}}:{}),
    ...(compiled?{executionCompilerVersion:1,durationSeconds:shot.durationSeconds,
      ...(director?{directorPlan:staging,executionMapping:director.manifest,executionMappingSha256:director.hash}:{}),
      ...(shot.action?{action:shot.action}:{}),...(shot.performance?{performance:shot.performance}:{}),
      directiveScope:'All action, performance, camera and audio directives apply ONLY to this shot. They are instructions, not spoken dialogue. No preceding or following scene. The only dialogue is audio.spokenScript.',
      editorial:{transition:shot.transition??'cut',execution:internalCuts
        ? 'Between generated clips only: post-production cut. Within this clip, render all explicitly planned internal cuts and timed beats; no unplanned scenes or dissolves.'
        : 'post-production-only; do not render other shots or dissolve inside this clip'}}:{}),
    ...(shot.camera ? { camera: shot.camera } : {}),
    ...(shot.transition ? { transition: isolated ? internalCuts
      ? 'Render planned internal cuts within this clip. This transition field applies only to the boundary after this generated clip; the cut to the next generated clip is handled separately.'
      : 'End only the current scene with stable framing and a brief natural hold. The next scene and any editorial cut are handled separately.' : shot.transition } : {}),
  });
  return context ? prefix + body + '\n' + productionVideoSuffix : body;
}
