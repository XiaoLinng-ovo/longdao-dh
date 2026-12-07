import type { CreativeBible, StoryTimeline, StoryBeat, ContinuityContract, ContinuityState, ProductionEnvironment, ProductionCharacter } from './original-production-plan.js';
import type { OriginalShot, ProductBrief } from './original-plan.js';

export const originalProductionPolicy =
  '必须先输出creativeBible（CreativeBible）和storyTimeline（StoryTimeline），再输出shots和continuityContracts。'
  + '必须定义全局视觉锚点，描述按用户创作要求设计的视觉关系；可定义多个场景，不强制木桌、自然光或手机实拍风格。'
  + '动作、景别、光线、节奏与展示方式按用户意图和商品特点设计；未指定风格时采用高动态、快节奏、多动作衔接，不采用站桩展示，禁止超过3秒的静止或缓慢平移；用户明确要求静态、慢节奏或长镜头时尊重其选择。动态展示不得暗示未经证实的功效。'
  + '节拍按语义需要划分，默认相邻节拍实际景别切换至少ceil(总秒数/3)次，不靠重复标签凑数；用户明确指定的风格优先。节拍不等于生成请求：shots的durationSeconds必须来自模型allowedShotDurations。'
  + 'creativeBible定义环境layout、lightSources及固定props；按商品创作，不照搬木桌示例。人物出镜须定义characters的id、identityDescription、wardrobe及必要外观，无人则为空。'
  + 'beats用绝对秒数连续覆盖全片；写visual、action、openingState、endingState、camera及有效环境/人物编号。位置、持物和动作状态衔接，互动写interaction(actorCharacterId,target,action,visibleResult)。'
  + 'factIds仅用商品事实；sellingPointCoverage逐项绑定节拍、演示动作和可见证据。先完整叙事再按合法时长分段；节拍不等于请求次数，同一生成片段不混用环境，换场换人须提前定义。'
  + '精简输出：仅creativeBible/storyTimeline的版本、快照、引用、授权及审核默认值由服务端补齐；若requiredOutput要求shotPlan，须保留version=1和整数durationSeconds，否则不输出shotPlan。共享设定只定义一次。'
  + 'continuityContracts按相邻片段顺序，仅补充超出设定及节拍状态的必要差异；无差异写空对象，由服务端补齐。不得省略关键衔接、互动或必写卖点，不承诺模型必然执行成功。';

export const productionVideoSuffix = '(遵循已确认分镜中的风格、动作节奏、光线和场景设定，不额外添加运镜、动作或风格要求)';
export interface ShotProductionContext {
  creativeBible: Pick<CreativeBible, 'globalVisualAnchor' | 'environments' | 'characters'>;
  environmentId: string;
  beats: { startSeconds: number; endSeconds: number; visual: string; action: string; openingState: string; endingState: string; interaction?: StoryBeat['interaction']; camera: StoryBeat['camera'] }[];
}
export class OriginalProductionError extends Error {
  readonly code = 'ORIGINAL_PLAN_INVALID';
}
const obj = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const str = (value: unknown, fallback = ''): string => typeof value === 'string' && value.trim() ? value.trim().slice(0, 4000) : fallback;
const strings = (value: unknown, fallback: string[] = []): string[] => Array.isArray(value) && value.every(v => typeof v === 'string') ? value.map(v => v.trim()).filter(Boolean) : fallback;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const choose = <T extends string>(value: unknown, values: readonly T[], fallback: T): T => values.includes(value as T) ? value as T : fallback;
const ref = (id: string) => ({ id, revision: 1 });
const fail = (message: string): never => { throw new OriginalProductionError(message); };
const ids = (value: unknown, count: number): number[] => {
  if (!Array.isArray(value) || value.some(id => !Number.isInteger(id) || Number(id) < 1 || Number(id) > count)) return fail('全片方案的factIds须引用已确认商品事实');
  return [...new Set(value as number[])];
};

function environment(value: unknown, index: number, anchor: string): ProductionEnvironment {
  const v = obj(value);
  if (!str(v.layout)) return fail('creativeBible.environments必须提供环境布局layout');
  return { id: str(v.id, 'environment-' + (index + 1)), name: str(v.name, '共享场景'), description: str(v.description, anchor),
    layout: str(v.layout), background: str(v.background, anchor), palette: strings(v.palette), materials: strings(v.materials),
    props: list(v.props).map((item, i) => { const p = obj(item); return { id: str(p.id, 'prop-' + (i + 1)), description: str(p.description), position: str(p.position), mustRemainConsistent: p.mustRemainConsistent !== false }; }),
    lightSources: list(v.lightSources).map((item, i) => { const p = obj(item); return { id: str(p.id, 'light-' + (i + 1)),
      kind: choose(p.kind, ['daylight', 'practical', 'studio'], 'daylight'), position: str(p.position, '场景自然光源'), direction: str(p.direction, '遵循全局视觉锚点'),
      softness: choose(p.softness, ['soft', 'hard'], 'soft'), intensityDescription: str(p.intensityDescription, '自然曝光'),
      ...(typeof p.colorTemperatureKelvin === 'number' && Number.isFinite(p.colorTemperatureKelvin) && p.colorTemperatureKelvin > 0 ? { colorTemperatureKelvin: p.colorTemperatureKelvin } : {}) }; }),
    referenceAssetIds: strings(v.referenceAssetIds), invariants: strings(v.invariants, [anchor, str(v.layout)]), allowedChanges: strings(v.allowedChanges) };
}

function character(value: unknown, index: number): ProductionCharacter {
  const v = obj(value);
  return { id: str(v.id, 'character-' + (index + 1)), role: str(v.role, '商品演示者'), identityDescription: str(v.identityDescription),
    appearance: str(v.appearance), hairAndMakeup: str(v.hairAndMakeup), wardrobe: str(v.wardrobe), accessories: strings(v.accessories),
    performanceStyle: str(v.performanceStyle, '干脆利落地演示商品'), referenceAssetIds: strings(v.referenceAssetIds), invariants: strings(v.invariants), allowedChanges: strings(v.allowedChanges) };
}

export function requireOriginalProduction(value: unknown): void {
  const v = obj(value);
  if (!Object.keys(obj(v.creativeBible)).length || !Object.keys(obj(v.storyTimeline)).length)
    fail('新分镜必须先输出creativeBible和storyTimeline，不得仅输出独立shots；请按requiredOutput重写');
}

export function normalizeOriginalProduction(value: Record<string, unknown>, brief: ProductBrief, shots: OriginalShot[], options?:{advisoryCoverage?:boolean}) {
  // Old saved storyboards remain readable; new generation calls require both documents.
  if (value.creativeBible === undefined && value.storyTimeline === undefined) return undefined;
  requireOriginalProduction(value);
  const b = obj(value.creativeBible), t = obj(value.storyTimeline), style = obj(b.visualStyle);
  const anchor = str(b.globalVisualAnchor);
  if (!anchor || anchor.length > 800) return fail('creativeBible必须定义不超过800字的globalVisualAnchor');
  const environments = list(b.environments).map((item, i) => environment(item, i, anchor));
  if (!environments.length) return fail('creativeBible必须定义至少一个共享环境及布局');
  const characters = list(b.characters).map(character);
  if (new Set(environments.map(e => e.id)).size !== environments.length || new Set(characters.map(c => c.id)).size !== characters.length)
    return fail('环境和人物编号不得重复');
  const usedFacts = [...new Set(shots.flatMap(s => s.factIds))];
  const bible: CreativeBible = { version: 1, id: str(b.id, 'creative-bible'), revision: 1, title: str(b.title, str(value.title)),
    creativeConcept: str(b.creativeConcept, str(value.creativeConcept)), audience: str(b.audience, '目标商品受众'), platform: str(b.platform, 'general'),
    language: str(b.language, 'zh-CN'), narrativeObjective: str(b.narrativeObjective, str(value.creativeConcept)),
    product: { briefSnapshot: { ...brief, facts: [...brief.facts], imageAssetIds: [...brief.imageAssetIds] },
      identityInvariants: strings(obj(b.product).identityInvariants, [brief.appearance]), allowedPresentationChanges: strings(obj(b.product).allowedPresentationChanges),
      requiredFactIds: obj(b.product).requiredFactIds === undefined ? usedFacts : ids(obj(b.product).requiredFactIds, brief.facts.length) },
    globalVisualAnchor: anchor, environments, characters,
    // Asset authorization stays with the existing server-side asset checks, never model approval.
    referenceAssets: [],
    visualStyle: { aspectRatio: str(style.aspectRatio, '9:16'), realism: str(style.realism, '遵循当前创作设定'), colorTreatment: str(style.colorTreatment, '遵循当前光线与色彩设定'),
      framingStyle: str(style.framingStyle, '按当前分镜构图'), cameraMovementStyle: str(style.cameraMovementStyle, '按当前镜头设计'), editingRhythm: str(style.editingRhythm, '按内容与用户创作要求') },
    creativeAtmosphere: strings(b.creativeAtmosphere), prohibitedVisuals: strings(b.prohibitedVisuals),
    prohibitedClaims: [...new Set([brief.prohibitedClaims, ...strings(b.prohibitedClaims)].filter(Boolean))] };
  const duration = shots.reduce((sum, shot) => sum + shot.durationSeconds, 0);
  let cursor = 0;
  const beats: StoryBeat[] = list(t.beats).map((item, index) => {
    const v = obj(item), range = obj(v.range), camera = obj(v.camera);
    if (typeof range.startSeconds !== 'number' || typeof range.endSeconds !== 'number' || !Number.isFinite(range.startSeconds) || !Number.isFinite(range.endSeconds)
      || Math.abs(range.startSeconds - cursor) > .001 || range.endSeconds <= range.startSeconds || range.endSeconds > duration + .001)
      return fail('storyTimeline.beats必须按全片绝对秒数连续覆盖，不得重叠、缺口或超时');
    if (!str(v.action) || !str(v.visual)) return fail('storyTimeline每个节拍必须提供具体action和visual');
    const startSeconds = cursor;
    cursor = Math.min(range.endSeconds, duration);
    const environmentId = str(v.environmentId, environments[0].id), characterIds = strings(v.characterIds);
    if (!environments.some(e => e.id === environmentId) || characterIds.some(id => !characters.some(c => c.id === id))) return fail('节拍引用了未定义的环境或人物');
    const interaction = obj(v.interaction);
    return { id: str(v.id, 'beat-' + (index + 1)), order: index + 1, range: { startSeconds, endSeconds: cursor },
      purpose: choose(v.purpose, ['hook', 'context', 'demonstration', 'evidence', 'payoff', 'call-to-action'], 'demonstration'), narrativeIntent: str(v.narrativeIntent, str(v.action)),
      environmentId, characterIds, visual: str(v.visual), action: str(v.action),
      ...(characterIds.includes(str(interaction.actorCharacterId)) ? { interaction: { actorCharacterId: str(interaction.actorCharacterId), target: str(interaction.target), action: str(interaction.action), visibleResult: str(interaction.visibleResult) } } : {}),
      camera: { framing: choose(camera.framing, ['wide', 'medium', 'close-up', 'macro'], 'medium'),
        movement: choose(camera.movement, ['static', 'push-in', 'pull-out', 'pan-left', 'pan-right', 'tilt-up', 'tilt-down', 'orbit', 'track'], 'track'),
        speed: camera.movement === 'static' ? 'static' : choose(camera.speed, ['slow', 'moderate', 'fast'], 'moderate'), target: str(camera.target, brief.name) },
      openingState: str(v.openingState, str(v.visual)), endingState: str(v.endingState, str(v.action)), factIds: ids(v.factIds ?? [], brief.facts.length),
      narrationCueIds: strings(v.narrationCueIds), captionCueIds: strings(v.captionCueIds) };
  });
  if (!beats.length || Math.abs(cursor - duration) > .001 || new Set(beats.map(beat => beat.id)).size !== beats.length) return fail('storyTimeline节拍必须唯一且覆盖全片时长');
  const coverage: StoryTimeline['sellingPointCoverage'] = list(t.sellingPointCoverage).flatMap(item => {
    try {
    const v = obj(item), factId = ids([v.factId], brief.facts.length)[0], beatIds = strings(v.beatIds);
    if (!beatIds.length || beatIds.some(id => !beats.some(beat => beat.id === id && beat.factIds.includes(factId))) || !str(v.demonstrationAction) || !str(v.expectedVisibleEvidence))
      return fail('每个卖点必须关联实际节拍、具体动作和可见证据');
    return [{ factId, required: bible.product.requiredFactIds.includes(factId), beatIds, demonstrationAction: str(v.demonstrationAction), expectedVisibleEvidence: str(v.expectedVisibleEvidence), narrationCueIds: strings(v.narrationCueIds) }];
    } catch(error) { if(options?.advisoryCoverage)return [];throw error; }
  });
  if (!options?.advisoryCoverage && [...new Set([...usedFacts, ...bible.product.requiredFactIds])].some(id => !coverage.some(c => c.factId === id))) return fail('所有使用或必写卖点必须绑定展示动作和画面证据');
  const timeline: StoryTimeline = { version: 1, id: str(t.id, 'story-timeline'), revision: 1, creativeBible: ref(bible.id), durationSeconds: duration,
    framesPerSecond: 24, beats, sellingPointCoverage: coverage, pacing: { targetChangeIntervalSeconds: { min: Math.min(...beats.map(beat => beat.range.endSeconds - beat.range.startSeconds)), max: Math.max(...beats.map(beat => beat.range.endSeconds - beat.range.startSeconds)) }, allowedChangeKinds: ['action', 'framing', 'focus'], exceptions: [] } };
  let start = 0;
  const enriched = shots.map(shot => {
    const end = start + shot.durationSeconds, within = beats.filter(beat => beat.range.startSeconds < end - .001 && beat.range.endSeconds > start + .001);
    if (new Set(within.map(beat => beat.environmentId)).size !== 1) return fail('同一生成片段不得混用环境，请调整节拍或片段边界');
    const beatFacts = new Set(within.flatMap(beat => beat.factIds));
    if (shot.factIds.some(id => !beatFacts.has(id)) || [...beatFacts].some(id => !shot.factIds.includes(id))) return fail('镜头与对应时间段的节拍factIds不一致');
    const localBeats = within.map(beat => ({ startSeconds: Math.max(start, beat.range.startSeconds) - start, endSeconds: Math.min(end, beat.range.endSeconds) - start, visual: beat.visual, action: beat.action,
      openingState: beat.openingState, endingState: beat.endingState, ...(beat.interaction ? { interaction: beat.interaction } : {}), camera: beat.camera }));
    start = end;
    const activeCharacterIds = new Set(within.flatMap(beat => beat.characterIds));
    return { ...shot, globalVisualAnchor: anchor, productionContext: { creativeBible: { globalVisualAnchor: anchor, environments: environments.filter(e => e.id === within[0].environmentId), characters: characters.filter(c => activeCharacterIds.has(c.id)) }, environmentId: within[0].environmentId, beats: localBeats } };
  });
  const contracts = sanitizeContinuityContracts(value.continuityContracts, bible, timeline, enriched);
  return { creativeBible: bible, storyTimeline: timeline, continuityContracts: contracts, shots: enriched, globalVisualAnchor: anchor };
}

function defaultState(bible: CreativeBible, beat: StoryBeat, outgoing: boolean): ContinuityState {
  const e = bible.environments.find(item => item.id === beat.environmentId)!;
  return { environmentId: e.id, product: { appearance: bible.product.briefSnapshot.appearance, position: '遵循共享环境布局', orientation: '遵循当前节拍', usageState: outgoing ? beat.endingState : beat.openingState },
    characters: beat.characterIds.map(id => { const c = bible.characters.find(item => item.id === id)!; return { characterId: id, wardrobe: c.wardrobe, pose: outgoing ? beat.endingState : beat.openingState, heldProps: [] }; }),
    propStates: e.props.map(p => ({ propId: p.id, state: p.description, position: p.position })), framing: beat.camera.framing,
    screenDirection: 'stationary', lighting: e.lightSources.map(light => light.position + ' ' + light.direction).join('；') || bible.globalVisualAnchor,
    actionPhase: outgoing ? beat.endingState : beat.openingState };
}

function state(value: unknown, defaults: ContinuityState, previous?: ContinuityState): ContinuityState {
  const v = obj(value), p = obj(v.product);
  const inherited = previous?.environmentId === defaults.environmentId ? previous : defaults;
  return { ...defaults, product: { appearance: str(p.appearance, defaults.product.appearance), position: str(p.position, inherited.product.position),
    orientation: str(p.orientation, inherited.product.orientation), usageState: str(p.usageState, defaults.product.usageState) },
    characters: defaults.characters.map(c => { const raw = obj(list(v.characters).find(item => obj(item).characterId === c.characterId));
      const prior = inherited.characters.find(item => item.characterId === c.characterId) ?? c;
      return { characterId: c.characterId, wardrobe: str(raw.wardrobe, prior.wardrobe), pose: str(raw.pose, c.pose), heldProps: strings(raw.heldProps, prior.heldProps) }; }),
    propStates: defaults.propStates.map(prop => { const raw = obj(list(v.propStates).find(item => obj(item).propId === prop.propId));
      const prior = inherited.propStates.find(item => item.propId === prop.propId) ?? prop;
      return { propId: prop.propId, state: str(raw.state, prior.state), position: str(raw.position, prior.position) }; }),
    framing: choose(v.framing, ['wide', 'medium', 'close-up', 'macro'], defaults.framing),
    screenDirection: choose(v.screenDirection, ['left-to-right', 'right-to-left', 'toward-camera', 'away-from-camera', 'stationary'], inherited.screenDirection),
    lighting: str(v.lighting, inherited.lighting), actionPhase: str(v.actionPhase, defaults.actionPhase) };
}

/** Fill descriptive omissions only; derive identifiers and clocks from the current plan. */
export function sanitizeContinuityContracts(value: unknown, bible: CreativeBible, timeline: StoryTimeline, shots: OriginalShot[]): ContinuityContract[] {
  const contracts: ContinuityContract[] = [];
  let boundary = 0;
  for (let i = 0; i < shots.length - 1; i++) {
    boundary += shots[i].durationSeconds;
    const outgoing = timeline.beats.find(beat => beat.range.startSeconds < boundary && beat.range.endSeconds >= boundary)!;
    const incoming = timeline.beats.find(beat => beat.range.startSeconds <= boundary && beat.range.endSeconds > boundary)!;
    const v = obj(list(value)[i]), edit = obj(v.edit), review = obj(v.review), previous = contracts.at(-1);
    const sameEnvironment = outgoing.environmentId === incoming.environmentId;
    const outState = state(v.outgoingState, defaultState(bible, outgoing, true), previous?.incomingState);
    const inState = state(v.incomingState, defaultState(bible, incoming, false), sameEnvironment ? outState : undefined);
    contracts.push({ version: 1, id: 'continuity-' + (i + 1), revision: 1, creativeBible: ref(bible.id), storyTimeline: ref(timeline.id),
      fromClip: ref('clip-' + (i + 1)), toClip: ref('clip-' + (i + 2)), fromBeatId: outgoing.id, toBeatId: incoming.id, boundaryTimeSeconds: boundary,
      relationship: sameEnvironment ? choose(v.relationship, ['continuous-action', 'detail-cutaway'], 'detail-cutaway') : 'scene-change',
      motivation: str(v.motivation, '承接前段动作并推进当前卖点'), outgoingState: outState, incomingState: inState,
      mustMatch: [...new Set<ContinuityContract['mustMatch'][number]>(['product-identity', ...(sameEnvironment ? ['environment', 'lighting', 'props'] as const : []),
        ...(outgoing.characterIds.some(id => incoming.characterIds.includes(id)) ? ['character-identity', 'wardrobe'] as const : []),
        ...strings(v.mustMatch).filter((item): item is ContinuityContract['mustMatch'][number] => ['product-identity', 'environment', 'character-identity', 'wardrobe', 'lighting', 'props', 'screen-direction', 'action-state'].includes(item))])],
      allowedDifferences: list(v.allowedDifferences).map(item => ({ aspect: str(obj(item).aspect), reason: str(obj(item).reason) })).filter(item => item.aspect && item.reason),
      referenceStrategy: 'shared-assets', referenceAssetIds: bible.product.briefSnapshot.imageAssetIds,
      edit: { videoTransition: 'cut', cutOn: choose(edit.cutOn, ['action', 'composition', 'speech-pause', 'scene-boundary'], sameEnvironment ? 'action' : 'scene-boundary'),
        audioBridge: choose(edit.audioBridge, ['continuous-master', 'ambience-bridge', 'independent'], previous?.edit.audioBridge ?? 'independent'), preserveWholeWords: true },
      review: { beforeBoundarySeconds: 1, afterBoundarySeconds: 1, requiredChecks: ['product', 'scene', 'character', 'action', 'voice', 'audio-seam'], onUncertain: choose(review.onUncertain, ['human-review', 'block'], 'human-review') },
      invalidationPolicy: 'changed-source-and-dependent-clips' });
  }
  return contracts;
}
