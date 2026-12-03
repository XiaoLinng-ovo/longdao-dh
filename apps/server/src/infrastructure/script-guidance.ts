export type LogicStep = { title: string; description: string; timeRange?: string };
export type ProductionTip = { category: string; title: string; detail: string };
export type ShotGuidance = { logicStage?: string; analysis?: string; subtitle?: string; camera?: string; transition?: string; soundEffect?: string;
  action?:string; performance?:string; delivery?:string; music?:string };
export type ScriptGuidance = { logicSteps?: LogicStep[]; productionTips?: ProductionTip[]; musicSuggestion?: string; performanceDirection?: string };
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
function optionalText(value: Record<string, unknown>, key: string, max: number) {
  if (value[key] === undefined) return {};
  if (typeof value[key] !== 'string' || (value[key] as string).length > max) throw new Error(`${key} 须为不超过 ${max} 字的文本`);
  return { [key]: (value[key] as string).trim() };
}
function requiredText(value: Record<string, unknown>, key: string, max: number): string {
  const result = optionalText(value, key, max)[key];
  if (!result) throw new Error(`${key} 须为非空文本`);
  return result;
}
export function validateShotGuidance(value: Record<string, unknown>): ShotGuidance {
  return Object.assign({}, ...['logicStage', 'analysis', 'subtitle', 'camera', 'transition', 'soundEffect', 'action', 'performance', 'delivery', 'music'].map(key => optionalText(value, key, key === 'analysis' ? 1200 : 500)));
}
export function validateScriptGuidance(value: Record<string, unknown>): ScriptGuidance {
  const result: ScriptGuidance = { ...optionalText(value, 'musicSuggestion', 1000), ...optionalText(value, 'performanceDirection', 1000) };
  if (value.logicSteps !== undefined) {
    if (!Array.isArray(value.logicSteps) || value.logicSteps.length > 12) throw new Error('logicSteps 须为不超过 12 项的数组');
    result.logicSteps = value.logicSteps.map(step => {
      if (!record(step)) throw new Error('logicSteps 每项须为对象');
      return { title: requiredText(step, 'title', 100), description: requiredText(step, 'description', 1200), ...optionalText(step, 'timeRange', 100) };
    });
  }
  if (value.productionTips !== undefined) {
    if (!Array.isArray(value.productionTips) || value.productionTips.length > 12) throw new Error('productionTips 须为不超过 12 项的数组');
    result.productionTips = value.productionTips.map(tip => {
      if (!record(tip)) throw new Error('productionTips 每项须为对象');
      return { category: requiredText(tip, 'category', 100), title: requiredText(tip, 'title', 100), detail: requiredText(tip, 'detail', 1500) };
    });
  }
  return result;
}

/** Advisory text cannot invalidate an otherwise executable original-video plan. */
export function sanitizeShotGuidance(value: Record<string, unknown>): ShotGuidance {
  return Object.fromEntries(['logicStage', 'analysis', 'subtitle', 'camera', 'transition', 'soundEffect', 'action', 'performance', 'delivery', 'music']
    .filter(key => typeof value[key] === 'string').map(key => [key, (value[key] as string).trim()]));
}

export function sanitizeScriptGuidance(value: Record<string, unknown>): ScriptGuidance {
  const result: ScriptGuidance = {};
  for (const key of ['musicSuggestion', 'performanceDirection'] as const)
    if (typeof value[key] === 'string') result[key] = value[key].trim();
  for (const key of ['logicSteps', 'productionTips'] as const) {
    const items = Array.isArray(value[key]) ? value[key] : [];
    const valid = items.flatMap<LogicStep | ProductionTip>(item => {
      try { return validateScriptGuidance({ [key]: [item] })[key] ?? []; } catch { return []; }
    });
    if (valid.length) Object.assign(result, { [key]: valid });
  }
  return result;
}
