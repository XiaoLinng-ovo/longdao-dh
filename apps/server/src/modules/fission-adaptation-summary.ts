import { isRecordLike } from '../workers/generation-output.js';
import type {OriginalPlan,ProductBrief} from '../infrastructure/original-plan.js';

type CoverageMode = 'audio-visual' | 'partial-audio' | 'visual-only' | 'no-audio' | 'unknown';

// Model/reference prose is excluded; core facts may only come from the confirmed product brief.
export function presentAdaptationSummary(input: {
  reference: { evidence: Record<string, unknown>; method: unknown } | null;
  hasScript: boolean; current: boolean;
  plans?:OriginalPlan[];brief?:ProductBrief;
}) {
  const evidence = input.reference?.evidence;
  const raw = evidence?.referenceCoverage;
  const productOnly = isRecordLike(evidence?.referenceAnalysis) && evidence.referenceAnalysis.basis === 'product-only';
  let mode: CoverageMode = 'unknown';
  let omittedSegments: number | undefined;
  if (productOnly) mode = 'unknown';
  else if (evidence?.noSpeech === true && evidence.noSpeechReason === 'no-audio-track') mode = 'no-audio';
  else if (isRecordLike(raw) && ['audio-visual', 'partial-audio', 'visual-only'].includes(String(raw.mode)) &&
      Number.isSafeInteger(raw.omittedSegments) && Number(raw.omittedSegments) >= 0 &&
      (raw.mode === 'audio-visual' ? raw.omittedSegments === 0 : raw.mode === 'visual-only' || Number(raw.omittedSegments) > 0)) {
    mode = raw.mode as CoverageMode;
    omittedSegments = Number(raw.omittedSegments);
  }
  const descriptions: Record<CoverageMode, string> = {
    'audio-visual': '已结合抽样画面和通过核查的口播理解；不代表逐帧或全部声音均已识别。',
    'partial-audio': '已结合抽样画面与其余可靠口播；存疑口播已排除，不补写缺失内容。',
    'visual-only': '没有可用的参考口播，仅参考抽样画面与结构；生成内容以保存的分镜脚本为准。',
    'no-audio': '素材没有音轨，仅参考抽样画面与结构，不代表识别出静音画面中的口播。',
    'unknown': '尚无可验证的覆盖记录；不推断口播、人物或原片事实。',
  };
  const method = isRecordLike(input.reference?.method) ? input.reference.method : {};
  const aspects = [
    ['hookPattern', '开头结构'], ['pacing', '叙事节奏'],
    ['demonstration', '展示方法'], ['conversion', '行动引导'],
  ] as const;
  return {
    version: 1 as const,
    status: input.hasScript ? input.current ? 'current' as const : 'needs-review' as const : 'pending' as const,
    coverage: { mode, description: productOnly ? '参考分析不可用；按本次保存的商品资料、创作要求和脚本继续，不声称已理解原片。' : descriptions[mode], ...(omittedSegments !== undefined ? { omittedSegments } : {}) },
    methods: aspects.map(([key, label]) => ({ key, label, available: !productOnly && typeof method[key] === 'string' && Boolean(method[key].trim()) })),
    replacements: [
      { label: '主体', description: '以本次保存的主体资料与参考图约束新画面，不沿用原片人物身份。' },
      { label: '事实', description: '新主张只允许引用主体已确认事实；原片卖点不作为本次事实依据。' },
      { label: '口播与场景', description: '借鉴抽象表达方法，重新编写口播与场景；实际内容以各版新分镜为准。' },
    ],
    ...(input.plans?.length && input.brief ? {variants:input.plans.flatMap((plan,index)=>{
      const a=plan.adaptation;
      if(!a)return [];
      return [{index:index+1,sourceDurationSeconds:a.sourceDurationSeconds,targetDurationSeconds:a.targetDurationSeconds,
        coreFacts:a.selectedFactIds.map(id=>input.brief!.facts[id-1]).filter((fact):fact is string=>typeof fact==='string').map(fact=>fact.slice(0,300)),
        retainedMethods:a.retainedMethods.map(key=>({key,label:aspects.find(([id])=>id===key)![1]})),
        omittedMethods:a.omittedMethods.map(({method,reason})=>({key:method,label:aspects.find(([id])=>id===method)![1],reason:{
          'time-budget':'目标时长有限','optional-expression':'本版不采用此表达','insufficient-evidence':'缺少可靠参考依据',
        }[reason]}))}];
    })}:{}),
  };
}
