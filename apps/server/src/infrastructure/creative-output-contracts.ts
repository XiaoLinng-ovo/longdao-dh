import type { OutputContract } from './structured-output.js';
import { adaptationMethods, omissionReasons } from './original-adaptation.js';
import { MAX_SUPPORTED_VIDEO_CLIP_SECONDS } from './ai-providers/seedance-capabilities.js';
import { expressionPlanFields } from './copywriting-policy.js';

const text = (maxLength = 1200, minLength = 1) => ({ type: 'string', minLength, maxLength });
const number = { type: 'number', minimum: 0 };
const integer = (minimum: number, maximum: number) => ({ type: 'integer', minimum, maximum });
const choice = (values: readonly string[]) => ({ type: 'string', enum: values });
const array = (items: unknown, maxItems = 100, minItems = 0) => ({ type: 'array', items, minItems, maxItems });
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const nullable = (schema: unknown) => ({ anyOf: [schema, { type: 'null' }] });
const framing = choice(['wide', 'medium', 'close-up', 'macro']);
const movement = choice(['static', 'push-in', 'pull-out', 'pan-left', 'pan-right', 'tilt-up', 'tilt-down', 'orbit', 'track']);
const range = object({ startSeconds: number, endSeconds: number });
const facts = (count: number) => array(integer(1, Math.max(1, count)), count ? 20 : 0);
const seconds = integer(1, MAX_SUPPORTED_VIDEO_CLIP_SECONDS);

export function creativeConceptContract(factCount: number, reference: boolean, copywriting = false): OutputContract {
  const concept = { angle: text(reference ? 500 : 300), hook: text(reference ? 500 : 300), demonstration: text(reference ? 1200 : 300),
    payoff: text(reference ? 500 : 300), factIds: facts(factCount),
    ...(copywriting ? { expressionPlan: object(Object.fromEntries(expressionPlanFields.map(key => [key, text(600)]))) } : {}) };
  const schema = reference ? object({
    mechanisms: array(object({ id: text(40), function: text(500), relationship: text(), interpretation: text(),
      evidence: array(object({ observationId: text(80), quote: text(1000) }), 6, 1) }), 12, 1),
    concepts: array(object({ ...concept, whyItFitsProduct: text(), mappings: array(object({ mechanismId: text(40),
      decision: choice(['retain', 'replace', 'omit']), reason: text(), productFactIds: facts(factCount), expression: text() }), 12, 1) }), 3, 3),
    selectedIndex: integer(0, 2), selectionReason: text(),
  }) : object({ concepts: array(object({ ...concept,
    scores: object(Object.fromEntries(['hook', 'evidence', 'naturalness', 'feasibility', 'distinctness'].map(key => [key, { type: 'number', minimum: 0, maximum: 5 }]))) }), 3, 3) });
  return { name: (reference ? 'reference_concepts' : 'creative_concepts') + (copywriting ? '_copywriting_v1' : '_v1'), version: 1, schema };
}

function directorPlan(factCount: number) {
  return object({ version: { type: 'integer', const: 1 }, purpose: text(150), durationSeconds: seconds,
    subject: text(400), setting: text(400), productEvidenceRefs: facts(factCount), openingState: text(300),
    actionBeats: array(object({ start: number, end: number, action: text(80), endState: text(80) }), 180, 1),
    cameraPlan: object({ framing, movement, speed: choice(['static', 'slow', 'moderate', 'fast']), target: text(200) }),
    endingState: text(300), performance: text(400), voiceover: text(180, 0),
    delivery: object({ emotion: text(80), emphasis: array(text(25), 6), pauseAfter: array(text(25), 6) }),
    soundDesign: object({ music: text(400, 0), effects: array(text(80), 4) }),
    editPlan: object({ transition: choice(['cut']), caption: text(180, 0) }), continuityGroup: text(80) });
}

/** Canonical model draft only. IDs, snapshots, execution projections and reviews are server-owned. */
export function draftScriptContract(factCount: number): OutputContract {
  return { name: 'editable_script_v1', version: 1, schema: object({
    title: text(200), creativeConcept: text(1500, 0), adaptationNotes: text(1500, 0), publishCopy: text(2000, 0),
    shots: array(object({ durationSeconds: seconds, visual: text(24000), videoPrompt: text(24000),
      voiceover: text(12000, 0), sellingPoint: text(4000, 0), factIds: facts(factCount),
      subtitle: text(4000, 0), camera: text(4000, 0), action: text(12000, 0),
      performance: text(4000, 0), delivery: text(4000, 0), music: text(2000, 0),
      soundEffect: text(2000, 0), transition: text(2000, 0) }), 45, 1),
    claimWarnings: array(text(2000), 30),
  }) };
}

export function originalScriptContract(options: { factCount: number; director: boolean; reference: boolean; batch: boolean; repair: boolean }): OutputContract {
  const ids = facts(options.factCount);
  const shot = options.director ? { shotPlan: directorPlan(options.factCount), logicStage: text(500, 0), analysis: text(1200, 0) }
    : { durationSeconds: seconds, visual: text(2000), videoPrompt: text(4000), voiceover: text(180, 0), sellingPoint: text(500, 0), factIds: ids,
      subtitle: text(500, 0), camera: text(500, 0), action: text(500, 0), performance: text(500, 0), delivery: text(500, 0), music: text(500, 0),
      soundEffect: text(500, 0), transition: choice(['cut']), logicStage: text(500, 0), analysis: text(1200, 0) };
  const properties: Record<string, unknown> = {
    title: text(200), creativeConcept: text(1500), adaptationNotes: text(1500), publishCopy: text(2000, 0), shots: array(object(shot), 45, 1),
    adaptation: object({ strategyVersion: { type: 'integer', const: 1 }, sourceDurationSeconds: { anyOf: [{ type: 'number', exclusiveMinimum: 0, maximum: 600 }, { type: 'null' }] },
      targetDurationSeconds: integer(1, 180), coreObjective: text(300), selectedFactIds: ids, retainedMethods: array(choice(adaptationMethods), 4),
      omittedMethods: array(object({ method: choice(adaptationMethods), reason: choice(omissionReasons) }), 4),
      actionOutline: array(object({ shotIndex: integer(1, 45), action: text(400) }), 45, 1) }),
    logicSteps: array(object({ title: text(100), timeRange: text(100), description: text(1200) }), 12),
    musicSuggestion: text(1000, 0), performanceDirection: text(1000, 0),
    productionTips: array(object({ category: text(100), title: text(100), detail: text(1500) }), 12),
  };
  if (!options.repair) Object.assign(properties, {
    creativeBible: object({ globalVisualAnchor: text(800), audience: text(1000, 0), narrativeObjective: text(1500, 0),
      creativeAtmosphere: array(text(500), 20), prohibitedVisuals: array(text(500), 30),
      visualStyle: object({ aspectRatio: text(100, 0), realism: text(500, 0), colorTreatment: text(500, 0), framingStyle: text(500, 0), cameraMovementStyle: text(500, 0), editingRhythm: text(500, 0) }),
      environments: array(object({ id: text(80), name: text(200, 0), description: text(2000, 0), layout: text(2000), background: text(2000, 0),
        palette: array(text(100), 20), materials: array(text(200), 20),
        props: array(object({ id: text(80), description: text(1000), position: text(500), mustRemainConsistent: { type: 'boolean' } }), 40),
        invariants: array(text(1000), 20), allowedChanges: array(text(1000), 20),
        lightSources: array(object({ id: text(80), kind: choice(['daylight', 'practical', 'studio']), position: text(500), direction: text(500),
          softness: choice(['soft', 'hard']), intensityDescription: text(500, 0), colorTemperatureKelvin: nullable({ type: 'number', exclusiveMinimum: 0 }) }), 12, 1) }), 45, 1),
      characters: array(object({ id: text(80), role: text(500, 0), identityDescription: text(1500), appearance: text(1500, 0), hairAndMakeup: text(1000, 0),
        wardrobe: text(1000), accessories: array(text(500), 20), performanceStyle: text(1000, 0), invariants: array(text(1000), 20), allowedChanges: array(text(1000), 20) }), 20) }),
    storyTimeline: object({ beats: array(object({ id: text(80), range, environmentId: text(80), characterIds: array(text(80), 20),
      visual: text(2000), action: text(2000), openingState: text(1000), endingState: text(1000), factIds: ids,
      purpose: choice(['hook', 'context', 'demonstration', 'evidence', 'payoff', 'call-to-action']), narrativeIntent: text(1200, 0),
      interaction: nullable(object({ actorCharacterId: text(80), target: text(500), action: text(1000), visibleResult: text(1000) })),
      camera: object({ framing, movement, speed: choice(['static', 'slow', 'moderate', 'fast']), target: text(200) }) }), 180, 1),
      sellingPointCoverage: array(object({ factId: integer(1, Math.max(1, options.factCount)), beatIds: array(text(80), 180, 1),
        demonstrationAction: text(1200), expectedVisibleEvidence: text(1200) }), options.factCount) }),
    continuityContracts: array(object({ motivation: text(1200, 0), outgoingState: nullable(continuityState()), incomingState: nullable(continuityState()) }), 44),
  });
  if (options.reference) properties.timelineTrace = array(object({ beatId: text(80), mechanismIds: array(text(40), 12), audienceChange: text(), audioVisualRelation: text() }), 180, 1);
  const plan = object(properties);
  return { name: 'original_script_v1', version: 1, schema: options.batch ? object({ variants: array(plan, 1, 1) }) : plan };
}

function continuityState() {
  return object({ environmentId: text(80), product: object({ appearance: text(2000, 0), position: text(1000, 0), orientation: text(1000, 0), usageState: text(1000, 0) }),
    characters: array(object({ characterId: text(80), wardrobe: text(1000, 0), pose: text(1000, 0), heldProps: array(text(500), 40) }), 20),
    propStates: array(object({ propId: text(80), state: text(1000, 0), position: text(1000, 0) }), 40), framing,
    screenDirection: choice(['left-to-right', 'right-to-left', 'toward-camera', 'away-from-camera', 'stationary']), lighting: text(1000, 0), actionPhase: text(1000, 0) });
}

export const contractInstruction = (contract: OutputContract) =>
  '实际输出以此JSON Schema为准，前面的requiredOutput只是说明示例。所有required字段均返回，不添加服务端元数据；无建议时用空数组或空字符串，可空的互动、色温及接续状态无额外决策时写null。导演模式只返回shotPlan执行源及镜头分析，外层画面、口播和时长由服务端编译。subtitle和shotPlan.editPlan.caption只写观众实际看到的字幕正文，禁止混入几到几秒、时间区间、列表序号、制作指令或来源标签。显示时间由镜头时间轴控制；剪辑安排放productionTips，资料来源与未核实提醒放claimWarnings，不作为默认上屏文案。用户明确要求上屏的文字原样尊重，商品规格、数字和正文中的时长不是制作指令。Schema：' + JSON.stringify(contract.schema);
