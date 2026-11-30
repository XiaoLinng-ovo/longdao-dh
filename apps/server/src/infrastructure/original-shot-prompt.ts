import { LEGACY_ORIGINAL_EXECUTION_POLICY, COMPILED_ORIGINAL_EXECUTION_POLICY, type NativeAudioDirection } from './original-execution.js';
import type { OriginalShot, ProductBrief } from './original-plan.js';
import { compileDirectorShotPlan } from './director-shot-plan.js';

export function originalShotPrompt(shot: OriginalShot, brief: ProductBrief, continuePreviousFrame: boolean, audio?: NativeAudioDirection) {
  const isolated = Boolean(audio && audio.executionPolicy !== LEGACY_ORIGINAL_EXECUTION_POLICY);
  const compiled=audio?.executionPolicy===COMPILED_ORIGINAL_EXECUTION_POLICY;
  const director=compiled&&shot.shotPlan?compileDirectorShotPlan(shot.shotPlan,brief.facts):null;
  if(director)shot={...shot,...director.projection};
  const staging=director?Object.fromEntries(Object.entries(director.plan).filter(([key])=>!['voiceover','delivery','soundDesign','editPlan'].includes(key))):null;
  return JSON.stringify({
    instruction: 'Create a NEW product advertising shot. ' + (continuePreviousFrame && isolated
      ? 'The reference image is the actual last decoded frame of the preceding generated shot. Use it for product identity, lighting and framing continuity across an editorial cut, not as an obligation to continue the same person or pose. The current scene alone determines whether a person is present. A product-only reference does not prohibit a model wearing the product in this new shot. Do not render an in-shot transformation or any preceding or following scene.'
      : continuePreviousFrame
      ? 'The reference image is the actual last decoded frame of the preceding generated shot. Continue its subject, clothing, pose, composition, lighting and motion naturally into this scene. Preserve product identity using the reference and product facts. Do not introduce an abrupt appearance or instant dressing within this continuous shot.'
      : 'Preserve the exact product identity from the product reference image. The reference constrains the product, not the staging: a product-only or person-removed image does not prohibit a new model wearing that same product when this shot explicitly calls for one. Follow the current shot scene and visual for model presence, pose and setting; do not inherit product-only staging from a preceding shot. Coordinate opening and ending composition, product position, lighting and motion for a natural editorial cut, not a guaranteed seamless transformation.')
      + ' User-specified prohibitions remain binding. Camera and transition are visual staging and editorial guidance only; do not generate another shot or add effects across clips. ' + (audio ? 'No subtitles, text overlays or logos added.' : 'No subtitles, text overlays, logos added, dialogue or voiceover.') + ' Do not recreate another creator or existing reference footage.'
      + (audio ? ' Generate synchronized native audio. Current visual, camera and spokenScript are authoritative; older scene summaries or staging in performanceDirection must not override them. Speak only spokenScript verbatim, without additions, paraphrases, omissions or rushed delivery. Keep a consistent narrator identity, natural expressive delivery, emphasis and pauses. Finish speech before the shot ends. Audio directions are not spoken dialogue.' : ' No dialogue or voiceover.'),
    product: { name: brief.name, appearance: brief.appearance, facts: shot.factIds.map(i => brief.facts[i - 1]), prohibitedClaims: brief.prohibitedClaims },
    scene: audio ? shot.visual : shot.videoPrompt,
    ...(audio ? { audio: { source: 'model-native', language: audio.language, spokenScript: audio.voiceover ? shot.voiceover : '',
      performanceDirection: compiled&&shot.delivery ? shot.delivery : audio.performanceDirection,
      musicSuggestion: audio.soundEffects ? compiled&&shot.music ? shot.music : audio.musicSuggestion : '',
      soundEffect: audio.soundEffects ? shot.soundEffect ?? '' : '',
      restrictions: audio.voiceover ? 'No extra speech, narration or lyrics; keep music below speech.' : 'No speech, dialogue, narration or lyrics.',
      ...(!audio.soundEffects ? { background: 'No music, sound effects or ambience.' } : {}) } } : {}),
    visual: shot.visual,
    ...(compiled?{executionCompilerVersion:1,durationSeconds:shot.durationSeconds,
      ...(director?{directorPlan:staging,executionMapping:director.manifest,executionMappingSha256:director.hash}:{}),
      ...(shot.action?{action:shot.action}:{}),...(shot.performance?{performance:shot.performance}:{}),
      directiveScope:'All action, performance, camera and audio directives apply ONLY to this shot. They are instructions, not spoken dialogue. No preceding or following scene. The only dialogue is audio.spokenScript.',
      editorial:{transition:shot.transition??'cut',execution:'post-production-only; do not render other shots or dissolve inside this clip'}}:{}),
    ...(shot.camera ? { camera: shot.camera } : {}),
    ...(shot.transition ? { transition: isolated ? 'End only the current scene with stable framing and a brief natural hold. The next scene and any editorial cut are handled separately.' : shot.transition } : {}),
  });
}
