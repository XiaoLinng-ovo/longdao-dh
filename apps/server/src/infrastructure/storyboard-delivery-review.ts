import type { OriginalPlan } from './original-plan.js';
import { recreationOptions } from './recreation-options.js';

export const storyboardDeliveryPolicy = '本次生成设置决定执行方式，用户脚本决定画面、动作、顺序和内容。音效关闭时不执行soundEffect和soundDesign.effects；配音关闭时不朗读voiceover，但保留原文供事实核对，必写内容须通过实际启用的字幕或画面表达。'
  + '这些开关与历史脚本建议不一致由执行层处理，不属于商品事实错误、创意缺陷或planConsistent失败，不写入issues或warnings，不要求用户删除脚本、打开开关或重新创作。'
  + '不能因用户明确选择静态展示、固定机位、慢节奏、没有快剪、没有音效或配音而要求修改；默认新创作仍须满足表现力规则，但不得改写已确认脚本、口播或叙事。真实商品事实冲突、必写内容实际缺失和模型不支持的技术条件仍须检查。';

export function storyboardDeliveryContext(settings?: unknown) {
  const options = settings === undefined ? undefined : recreationOptions(settings);
  return {deliverySettings: options, deliveryExecution: {
    policy: storyboardDeliveryPolicy,
    voiceoverEnabled: options?.voiceover !== false,
    soundEffectsEnabled: options?.soundEffects !== false,
  }};
}

export function storyboardDeliveryReview(plan: OriginalPlan, settings?: unknown) {
  const context = storyboardDeliveryContext(settings);
  const {claimWarnings: _previousWarnings, ...script} = plan;
  // Only execution-only effect fields are projected. Keep every factual claim and the saved script intact.
  const effectivePlan = !context.deliveryExecution.soundEffectsEnabled ? {
    ...script, musicSuggestion: '', shots: script.shots.map(shot => ({
      ...shot, soundEffect: '无', music: '',
      ...(shot.shotPlan ? {shotPlan: {...shot.shotPlan, soundDesign: {music: '', effects: []}}} : {}),
    })),
  } : script;
  return {plan: effectivePlan, ...context};
}
