import { compileDirectorShotPlan } from './director-shot-plan.js';
import { OriginalPlanValidationError, validateOriginalPlan, type OriginalPlan, type OriginalShot, type ProductBrief } from './original-plan.js';
import { normalizeOriginalProduction } from './original-production.js';
import { validateContentAdaptation } from './original-adaptation.js';

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Editorial reviews are not video execution requirements. Do not send them into the legacy content gate. */
export function validateStoryboardExecution(value: unknown, brief: ProductBrief, _referenceText = '', _referenceVisuals: string[] = [], durationSeconds?: number, settings?: unknown): OriginalPlan {
  if(!record(value))return validateOriginalPlan(value,brief,'',[],durationSeconds,settings);
  const plan = validateStoryboardDraft(value, brief);
  let total = 0;
  for (const [index, shot] of plan.shots.entries()) {
    if (!Number.isInteger(shot.durationSeconds) || shot.durationSeconds <= 0)
      throw new OriginalPlanValidationError(`第 ${index + 1} 个生成片段需要填写整数秒时长`);
    if (!shot.visual.trim() && !shot.videoPrompt.trim())
      throw new OriginalPlanValidationError(`第 ${index + 1} 个生成片段缺少视频生成内容`);
    if (!shot.visual.trim()) shot.visual = shot.videoPrompt;
    if (!shot.videoPrompt.trim()) shot.videoPrompt = shot.visual;
    if (shot.shotPlan) {
      try { compileDirectorShotPlan(shot.shotPlan, brief.facts); }
      catch {
        const editable=shot as OriginalShot & {uncompiledFields?:Record<string,unknown>};
        editable.uncompiledFields = { ...editable.uncompiledFields, shotPlan:shot.shotPlan };
        delete shot.shotPlan;
      }
    }
    // Fact links are optional display metadata, not a content approval gate.
    shot.factIds = shot.factIds.filter(id => Number.isInteger(id) && id >= 1 && id <= brief.facts.length);
    total += shot.durationSeconds;
  }
  if (durationSeconds !== undefined && total !== durationSeconds)
    throw new OriginalPlanValidationError(`请求片段总时长 ${total} 秒与已选 ${durationSeconds} 秒不一致，请确认实际生成计划`);
  return plan;
}

/** Draft storage is not execution approval. Keep incomplete work and report advice separately. */
export function validateStoryboardDraft(value: unknown, brief: ProductBrief): OriginalPlan {
  if (!record(value) || !Array.isArray(value.shots) || !value.shots.length || value.shots.length > 45 || value.shots.some(s => !record(s)))
    throw new OriginalPlanValidationError('分镜草稿需要包含 1 至 45 个镜头对象；原始响应已保留，未自动重新请求模型');
  const warnings = new Set<string>(Array.isArray(value.claimWarnings) ? value.claimWarnings.filter((s): s is string => typeof s === 'string') : []);
  let segmentStartSeconds = 0;
  let knownSegmentStart = true;
  const shots = value.shots.map((raw, index) => {
    let shot = raw as Record<string, unknown>;
    if (shot.shotPlan) {
      try {
        const compiled = compileDirectorShotPlan(shot.shotPlan, brief.facts, knownSegmentStart ? segmentStartSeconds : 0);
        shot = { ...shot, ...compiled.projection, shotPlan: compiled.plan };
      } catch (error) { warnings.add(`镜头 ${index + 1} 执行计划待完善：${error instanceof Error ? error.message : '结构不完整'}`); }
    }
    const seconds = Number(shot.durationSeconds);
    if (!Number.isFinite(seconds) || seconds <= 0) warnings.add(`镜头 ${index + 1} 时长待填写`);
    // Internal cuts never create clips; offsets come only from preceding clip durations.
    if (Number.isFinite(seconds) && seconds > 0) segmentStartSeconds += seconds;
    else knownSegmentStart = false;
    shot={...shot};
    const uncompiledFields:Record<string,unknown>=record(shot.uncompiledFields)?{...shot.uncompiledFields}:{};
    for(const key of ['logicStage','analysis','subtitle','camera','transition','soundEffect','action','performance','delivery','music']) {
      if(shot[key]!==undefined&&typeof shot[key]!=='string'){uncompiledFields[key]=shot[key];delete shot[key];}
    }
    if(Object.keys(uncompiledFields).length)shot.uncompiledFields=uncompiledFields;
    return { ...shot, index: index + 1, durationSeconds: Number.isFinite(seconds) ? seconds : 0,
      visual: typeof shot.visual === 'string' ? shot.visual : '', videoPrompt: typeof shot.videoPrompt === 'string' ? shot.videoPrompt : '',
      voiceover: typeof shot.voiceover === 'string' ? shot.voiceover : '', sellingPoint: typeof shot.sellingPoint === 'string' ? shot.sellingPoint : '',
      factIds: Array.isArray(shot.factIds) ? shot.factIds : [] } as OriginalShot;
  });
  const projection={...value};
  const uncompiledMetadata:Record<string,unknown>=record(value.uncompiledMetadata)?{...value.uncompiledMetadata}:{};
  for(const key of ['musicSuggestion','performanceDirection'])if(projection[key]!==undefined&&typeof projection[key]!=='string') {
    uncompiledMetadata[key]=projection[key];delete projection[key];
  }
  for(const [key,fields] of [['logicSteps',['title','description']],['productionTips',['category','title','detail']]] as const)if(projection[key]!==undefined) {
    const items=projection[key];
    if(!Array.isArray(items)||items.some(item=>!record(item)||fields.some(field=>typeof item[field]!=='string')||(item.timeRange!==undefined&&typeof item.timeRange!=='string'))) {
      uncompiledMetadata[key]=items;delete projection[key];
    }
  }
  try { const compiled=normalizeOriginalProduction(value,brief,shots,{advisoryCoverage:true});if(compiled)Object.assign(projection,compiled); }
  catch(error) {
    for(const key of ['creativeBible','storyTimeline','continuityContracts'])if(key in projection){uncompiledMetadata[key]=projection[key];delete projection[key];}
    warnings.add(`连续性资料待完善：${error instanceof Error?error.message:'结构不完整'}`);
  }
  if(value.adaptation!==undefined)try { projection.adaptation=validateContentAdaptation(value.adaptation,shots,brief.facts.length); }
  catch { uncompiledMetadata.adaptation=value.adaptation;delete projection.adaptation;warnings.add('内容适配说明不完整，已保留原文，不影响草稿确认'); }
  if(value.referenceAdaptation!==undefined) {uncompiledMetadata.referenceAdaptation=value.referenceAdaptation;delete projection.referenceAdaptation;}
  if(Object.keys(uncompiledMetadata).length)warnings.add('部分辅助资料结构不完整，原文已保留，未触发模型重写');
  return { ...projection, ...(Object.keys(uncompiledMetadata).length?{uncompiledMetadata}:{}),title: typeof value.title === 'string' ? value.title : '',
    creativeConcept: typeof value.creativeConcept === 'string' ? value.creativeConcept : '',
    adaptationNotes: typeof value.adaptationNotes === 'string' ? value.adaptationNotes : '',
    publishCopy: typeof value.publishCopy === 'string' ? value.publishCopy : '', shots, claimWarnings: [...warnings] } as OriginalPlan;
}
