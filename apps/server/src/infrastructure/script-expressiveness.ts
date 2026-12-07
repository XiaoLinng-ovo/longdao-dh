import type { OriginalPlan } from './original-plan.js';

export const scriptExpressivenessPolicy = '商品事实、卖点和用户原意不可擅改，不等于少动作、慢动作或站桩展示。未明确指定具体动作风格时，默认采用高动态、快节奏、多动作衔接的短视频表现手法，开场立即展示有效动作或结果，持续提供新信息，不以空等凑时长。禁止超过3秒的静止或缓慢平移镜头。'
  + '默认时间线中景、近景、特写等实际景别切换次数至少为ceil(总秒数/3)，按相邻节拍camera.framing实际变化计数，重复同一景别或在文案中罗列景别不算切换；必须写出连续覆盖全片的storyTimeline.beats及对应动作。'
  + '默认画面、动作、运镜不得出现缓慢、静止、停顿、定格或slow等慢节奏指令，不以改同义词绕过检查。快节奏靠动作、构图和信息推进，不靠加速口播、后期倍速、商品变形或编造功效。'
  + '用户明确指定慢节奏、静态、固定机位或长镜头等具体风格时优先遵循，不套用默认切换次数和禁词。生成片段与创意节拍分离，生成时长仍须符合模型能力，不为切换次数伪造接口能力。';

export class ScriptExpressivenessError extends Error {
  readonly code = 'SCRIPT_EXPRESSIVENESS_FAILED';
}

function affirmative(text: string) {
  const style = '(?:缓慢|静态|静止|停顿|定格|慢动作|慢节奏|固定机位|长镜头|快剪|slow(?:ly)?|static|freeze|pause)';
  const negated = new RegExp('(?:不要|不得|禁止|避免|不允许|不能|不采用|无需|无需使用|\\b(?:no|not|avoid|without|do not))\\s*[^，。；\\n,;.!?]{0,12}?' + style
    + '(?:\\s*(?:、|或|和|以及|\\bor\\b|\\band\\b)\\s*' + style + ')*', 'gi');
  return text.replace(negated, '').replace(/(?:不|无)(?:缓慢|静态|静止|停顿|定格|慢动作|慢节奏)/g, '');
}

export function hasExplicitPacingStyle(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const instructions = value as {system?: unknown; user?: unknown};
  return [instructions.system, instructions.user].some(text => typeof text === 'string'
    && /慢节奏|慢动作|缓慢|静态|静止|固定机位|长镜头|定格|slow.motion|slow.pac|static.camera|long.take/i.test(affirmative(text)));
}

export function assertScriptExpressiveness(plan: OriginalPlan, creativeInstructions?: unknown) {
  if (hasExplicitPacingStyle(creativeInstructions)) return;
  const duration = plan.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0);
  const beats = plan.storyTimeline?.beats ?? [];
  const requiredChanges = Math.ceil(duration / 3);
  const changes = beats.slice(1).filter((beat, index) => beat.camera.framing !== beats[index].camera.framing).length;
  const issues: string[] = [];
  if (changes < requiredChanges) issues.push(`总时长${duration}秒，实际景别切换${changes}次，至少需要${requiredChanges}次`);
  for (const [index, beat] of beats.entries()) {
    const text = affirmative([beat.visual, beat.action, beat.openingState, beat.endingState].join('；'));
    if (/缓慢|静止|停顿|定格|慢动作|慢节奏|\b(?:slow|slowly|static|freeze|pause)\b/i.test(text)) issues.push(`第${index + 1}节拍含慢节奏画面指令`);
    if (beat.range.endSeconds - beat.range.startSeconds > 3 && /缓慢|慢速|\bslow\b/i.test(JSON.stringify(beat.camera))) issues.push(`第${index + 1}节拍缓慢运镜超过3秒`);
  }
  for (const shot of plan.shots) {
    const text = affirmative([shot.visual, shot.videoPrompt, shot.action, shot.camera, shot.performance,
      ...(shot.shotPlan?.actionBeats.map(beat => [beat.action, beat.endState].join('；')) ?? [])].filter(Boolean).join('；'));
    if (/缓慢|静止|停顿|定格|慢动作|慢节奏|\b(?:slow|slowly|freeze|pause)\b/i.test(text)) issues.push(`第${shot.index}生成片段含慢节奏画面指令`);
    if (shot.durationSeconds > 3 && shot.shotPlan?.cameraPlan.speed === 'slow') issues.push(`第${shot.index}生成片段缓慢运镜超过3秒`);
  }
  if (issues.length) throw new ScriptExpressivenessError('表现力不合格：' + [...new Set(issues)].slice(0, 8).join('；') + '。保留商品事实、卖点、总时长和用户限制，重写动作衔接与实际景别时间线，不得只修改描述或降低标准。');
}
