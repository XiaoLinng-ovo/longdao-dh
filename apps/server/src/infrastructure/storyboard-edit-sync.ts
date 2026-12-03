import type { StoryBeat, StoryTimeline, CreativeBible, ContinuityContract } from './original-production-plan.js';
import { sanitizeContinuityContracts } from './original-production.js';
import { compileDirectorShotPlan, validateDirectorShotPlan } from './director-shot-plan.js';
import type { OriginalShot } from './original-plan.js';

const record = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const overlaps = (beat: StoryBeat, start: number, end: number) => beat.range.startSeconds < end - .001 && beat.range.endSeconds > start + .001;

/** Called only on draft edits with a persisted baseline, never on paid execution snapshots. */
export function synchronizeStoryboardEdit(value: unknown, previous: unknown): unknown {
  if (!record(value) || !record(previous)) return value;
  if (Array.isArray(value.variants)) return { ...value, variants: value.variants.map((v: unknown, i: number) => synchronizeStoryboardEdit(v, previous.variants?.[i])) };
  if (!Array.isArray(value.shots) || !Array.isArray(previous.shots) || !record(value.storyTimeline) || !Array.isArray(value.storyTimeline.beats)) return value;
  const timeline = structuredClone(value.storyTimeline) as StoryTimeline;
  const oldTimeline = previous.storyTimeline as StoryTimeline | undefined;
  if (!oldTimeline?.beats) return value;
  const issues: string[] = [];
  const project = (shot: Record<string, any>) => {
    const facts = (value.creativeBible as CreativeBible)?.product?.briefSnapshot?.facts;
    if (!facts || !shot.shotPlan) return shot;
    try { const compiled = compileDirectorShotPlan(shot.shotPlan, facts); return { ...shot, ...compiled.projection, shotPlan: compiled.plan }; }
    catch (error) { issues.push('结构化分镜待完善：' + (error instanceof Error ? error.message : '请核对动作字段')); return shot; }
  };
  const submittedTimelineChanged = !equal(value.storyTimeline.beats, oldTimeline.beats);
  let start = 0;
  const shots = value.shots.map((raw: Record<string, any>, index: number) => {
    const old = previous.shots[index], end = start + Number(raw.durationSeconds);
    if (!record(old) || raw.durationSeconds !== old.durationSeconds) { issues.push('片段时长或数量已变化，请核对故事时间线'); start = end; return raw; }
    let shot = { ...raw };
    const before = oldTimeline.beats.filter(b => overlaps(b, start, end));
    const edited = timeline.beats.filter(b => overlaps(b, start, end));
    const timelineChanged = !equal(before, value.storyTimeline.beats.filter((b: StoryBeat) => overlaps(b, start, end)));
    if (record(raw.shotPlan) && record(old.shotPlan)) {
      const p = structuredClone(raw.shotPlan);
      const prior: Record<string, any> = { ...old.shotPlan,
        actionBeats: Array.isArray(old.shotPlan.actionBeats) ? old.shotPlan.actionBeats : [],
        cameraPlan: record(old.shotPlan.cameraPlan) ? old.shotPlan.cameraPlan : {} };
      try { validateDirectorShotPlan(p, value.creativeBible?.product?.briefSnapshot?.facts?.length ?? raw.factIds?.length ?? 0); }
      catch (error) {
        issues.push('结构化分镜待完善：' + (error instanceof Error ? error.message : '请核对动作字段'));
        start = end; return shot;
      }
      if (!equal(p.actionBeats, prior.actionBeats) && p.endingState === prior.endingState
        && prior.endingState === prior.actionBeats.at(-1)?.endState) p.endingState = p.actionBeats.at(-1)?.endState ?? p.endingState;
      shot.shotPlan = p;
      const changed = (key: string) => !equal(p[key], prior[key]);
      const visualChanged = ['subject', 'setting', 'openingState', 'endingState', 'actionBeats', 'cameraPlan', 'productEvidenceRefs'].some(changed);
      if (timelineChanged) issues.push('结构化分镜请通过动作时间轴修改，避免两套动作互相覆盖');
      if (visualChanged && !timelineChanged) {
        const points = new Set([start, end, ...edited.flatMap(b => [Math.max(start, b.range.startSeconds), Math.min(end, b.range.endSeconds)])]);
        if (changed('actionBeats')) for (const b of p.actionBeats) { points.add(start + b.start); points.add(start + b.end); }
        const clocks = [...points].sort((a, b) => a - b);
        const replacement: StoryBeat[] = [];
        for (let i = 0; i < clocks.length - 1; i++) {
          const a = clocks[i], z = clocks[i + 1], source = edited.find(b => overlaps(b, a, z));
          if (!source) continue;
          const beat = { ...structuredClone(source), range: { startSeconds: a, endSeconds: z } };
          const action = p.actionBeats.find((b: any) => b.start <= a - start + .001 && b.end >= z - start - .001);
          const oldAction = prior.actionBeats.find((b: any) => b.start <= a - start + .001 && b.end >= z - start - .001);
          if (changed('actionBeats') && action && !equal(action, oldAction)) {
            const timingChanged = !oldAction || action.start !== oldAction.start || action.end !== oldAction.end;
            if (timingChanged || action.action !== oldAction.action) { beat.action = action.action; beat.visual = action.action; delete beat.interaction; }
            if (timingChanged || action.endState !== oldAction.endState) {
              beat.endingState = action.endState;
              if (beat.interaction) beat.interaction = { ...beat.interaction, visibleResult: action.endState };
            }
            const priorAction = p.actionBeats[p.actionBeats.indexOf(action) - 1];
            const oldPriorAction = oldAction && prior.actionBeats[prior.actionBeats.indexOf(oldAction) - 1];
            if (timingChanged || priorAction?.endState !== oldPriorAction?.endState) beat.openingState = priorAction?.endState ?? p.openingState;
          }
          if (changed('subject') || changed('setting')) beat.visual = [p.subject, p.setting, beat.action].join('；');
          if (changed('cameraPlan')) {
            beat.camera = { ...beat.camera };
            for (const key of ['framing','movement','speed','target'] as const)
              if (p.cameraPlan[key] !== prior.cameraPlan[key]) Object.assign(beat.camera, { [key]: p.cameraPlan[key] });
            if (beat.camera.movement === 'static') beat.camera.speed = 'static';
            else if (beat.camera.speed === 'static') beat.camera.speed = p.cameraPlan.speed;
          }
          if (changed('openingState') && a === start) beat.openingState = p.openingState;
          if (changed('endingState') && z === end) beat.endingState = p.endingState;
          if (changed('productEvidenceRefs')) beat.factIds = [...p.productEvidenceRefs];
          replacement.push(beat);
        }
        timeline.beats = timeline.beats.flatMap(b => {
          if (!overlaps(b, start, end)) return [b];
          return [...(b.range.startSeconds < start ? [{ ...b, range: { ...b.range, endSeconds: start } }] : []),
            ...replacement.filter(r => r.range.startSeconds >= b.range.startSeconds && r.range.startSeconds < b.range.endSeconds),
            ...(b.range.endSeconds > end ? [{ ...b, range: { ...b.range, startSeconds: end } }] : [])];
        });
      }
      shot = project(shot);
    } else {
      const visualChanged = raw.visual !== old.visual || raw.camera !== old.camera || raw.action !== old.action;
      if (visualChanged && !timelineChanged) issues.push(`第 ${index + 1} 个片段画面已修改，请同步编辑下方故事节拍后确认`);
      if (timelineChanged) {
        for (const beat of edited) {
          const prior = before.find(b=>b.id===beat.id);
          if (prior && beat.action !== prior.action && beat.visual === prior.visual) beat.visual = beat.action;
        }
        shot.visual = edited.map(b => b.visual).join('；');
        shot.videoPrompt = shot.visual;
        shot.action = edited.map(b => b.action).join('；');
        shot.factIds = [...new Set(edited.flatMap(b => b.factIds))];
        shot.camera = edited.map(b => [b.camera.framing, b.camera.movement, b.camera.speed, b.camera.target].join(' / ')).join('；');
      }
    }
    start = end;
    return shot;
  });
  if (shots.length !== previous.shots.length) issues.push('片段数量已变化，请核对故事时间线');
  // Only inherited neighbor openings follow a changed ending. Explicit openings remain untouched.
  for (let i = 1; i < timeline.beats.length; i++) {
    const outgoing = timeline.beats[i - 1], incoming = timeline.beats[i];
    const oldOut = oldTimeline.beats.find(b => b.range.endSeconds === outgoing.range.endSeconds);
    const oldIn = oldTimeline.beats.find(b => b.range.startSeconds === incoming.range.startSeconds);
    if (oldOut && oldIn && outgoing.environmentId === incoming.environmentId && oldOut.endingState === oldIn.openingState
      && incoming.openingState === oldIn.openingState && outgoing.endingState !== oldOut.endingState) {
      incoming.openingState = outgoing.endingState;
      let offset = 0;
      for (const shot of shots) {
        if (offset === incoming.range.startSeconds && shot.shotPlan?.openingState === oldIn.openingState) {
          shot.shotPlan = { ...shot.shotPlan, openingState: incoming.openingState };
          Object.assign(shot, project(shot));
        }
        offset += Number(shot.durationSeconds);
      }
    }
  }
  const changed = !equal(timeline.beats, oldTimeline.beats);
  if (!changed && !submittedTimelineChanged && Array.isArray(previous.storyboardEditReview)) {
    issues.push(...previous.storyboardEditReview.filter((message:string)=>equal(value.continuityContracts, previous.continuityContracts) || !message.startsWith('衔接')));
  }
  if (!changed && !issues.length && !previous.storyboardEditReview) return { ...value, shots };
  // Preserve existing IDs where possible; split pieces get stable unique IDs and coverage references.
  const seen = new Set<string>(), remap = new Map<string, string[]>();
  timeline.beats = timeline.beats.map((b, i) => {
    const base = b.id; let id = base; let suffix = 1;
    while (seen.has(id) || (id !== base && timeline.beats.some(item => item.id === id))) id = base + '-edit-' + suffix++;
    seen.add(id); remap.set(base, [...(remap.get(base) ?? []), id]);
    return { ...b, id, order: i + 1 };
  });
  timeline.sellingPointCoverage = timeline.sellingPointCoverage.map(c => {
    const ids = c.beatIds.flatMap(id => remap.get(id) ?? []).filter(id => timeline.beats.some(b => b.id === id && b.factIds.includes(c.factId)));
    const beats = timeline.beats.filter(b => ids.includes(b.id));
    const priorCoverage = oldTimeline.sellingPointCoverage.find(item=>item.factId===c.factId);
    const previousBeats = oldTimeline.beats.filter(b=>priorCoverage?.beatIds.includes(b.id));
    const demonstrationChanged = !equal(previousBeats.map(b=>[b.action,b.endingState]),beats.map(b=>[b.action,b.endingState]));
    return { ...c, beatIds: ids, ...(demonstrationChanged ? { demonstrationAction: beats.map(b => b.action).join('；'), expectedVisibleEvidence: beats.map(b => b.endingState).join('；') } : {}) };
  });
  let contracts = value.continuityContracts;
  if ((changed || !equal(value.continuityContracts, previous.continuityContracts)) && value.creativeBible) {
    const defaults = sanitizeContinuityContracts([], value.creativeBible, timeline, shots as OriginalShot[]);
    contracts = sanitizeContinuityContracts(value.continuityContracts, value.creativeBible, timeline, shots as OriginalShot[]).map((c: ContinuityContract, i: number) => {
      const next = defaults[i]; if (!next) return c;
      const result = structuredClone(c);
      for (const side of ['outgoingState', 'incomingState'] as const) {
        const oldContract = previous.continuityContracts?.[i];
        const oldId = side === 'outgoingState' ? oldContract?.fromBeatId : oldContract?.toBeatId;
        const oldBeat = oldTimeline.beats.find(b => b.id === oldId);
        const oldState = side === 'outgoingState' ? oldBeat?.endingState : oldBeat?.openingState;
        const desired = next[side];
        if (oldState !== desired.actionPhase) {
          const state = result[side];
          if (!state) { result[side] = desired; continue; }
          for (const key of ['actionPhase'] as const) if (!state[key] || state[key] === oldState) state[key] = desired[key];
          else if (state[key] !== desired[key] && state[key] === oldContract?.[side]?.[key]) issues.push('衔接状态有自定义设置，请核对修改后的动作衔接');
          if (!state.product?.usageState || state.product.usageState === oldState) state.product = { ...desired.product, ...state.product, usageState: desired.product.usageState };
          else if (state.product.usageState !== desired.product.usageState && state.product.usageState === oldContract?.[side]?.product?.usageState) issues.push('衔接商品状态有自定义设置，请核对修改后的动作衔接');
          for (const person of state.characters ?? []) if (person.pose === oldState) person.pose = desired.characters.find(p => p.characterId === person.characterId)?.pose ?? desired.actionPhase;
        }
        if (result[side]?.framing === oldBeat?.camera.framing) result[side].framing = desired.framing;
      }
      return { ...result, fromBeatId: next.fromBeatId, toBeatId: next.toBeatId };
    });
  }
  return { ...value, shots: shots.map(s => { const { productionContext: _derived, ...rest } = s; return rest; }), storyTimeline: timeline, continuityContracts: contracts,
    storyboardEditReview: [...new Set(issues)] };
}
