import { useCallback, useRef, useState } from 'react';
import { Copy, Download, Image, Play, Plus, RotateCcw, Video, X } from 'lucide-react';
import type { PersistedFission, RecreationStrategy } from '../../app/types';
import type { VideoMaterial } from '../../features/workspace/types';
import type { FissionBatchItem } from '../../services/fission-batch-api';
import type { StoryboardSaveResult } from '../../services/storyboard-validation';
import { saveExport } from '../../services/fission-export';
import { OperationProgress } from '../../components/OperationProgress';
import { OriginalCreativePanel } from './OriginalCreativePanel';
import { FissionTasks, type StoryboardDetail } from './FissionTasks';
import { FissionStageActivity, type FissionStage } from './FissionStageActivity';
import { AdaptationSummary } from './AdaptationSummary';
import { RecreationComparison } from './RecreationComparison';
import { recreationStrategyLabels, recreationStrategyOptions } from './recreation-strategies';
import { RecreationGenerationSettings } from './RecreationGenerationSettings';
import { fallbackRecreationOptions, sameRecreationOptions } from './recreation-options';

type Props = {
  item:FissionBatchItem; recreationSessionId?:string; productBriefPath?:string; material?:VideoMaterial; sourceLoading:boolean; sourceError:string;
  busy:boolean; onDirtyChange:(dirty:boolean)=>void; onDraftChange:(draft:Partial<PersistedFission>)=>void;
  onProductSaved:()=>void|Promise<void>; onCreate:()=>void; onGenerate:()=>void; onConfirm:()=>void; onCountChange:(count:number)=>void;
  notify:(message:string)=>void;
  onSaveStoryboard?:(detail:StoryboardDetail)=>Promise<StoryboardSaveResult>;
  paused?:boolean; progressStale?:boolean;
  onRetry?:()=>void;
  confirming?:boolean; confirmationError?:string;
};

export function creativeScriptText(bundle:StoryboardDetail) {
  return (bundle.variants??[bundle]).map((plan,index)=>[
    `版本 ${index+1}：${plan.title??''}`,`创意：${plan.creativeConcept??''}`,
    '完整新口播',...(plan.shots??[]).map(s=>s.voiceover??''),'分镜',
    ...(plan.shots??[]).map((s,i)=>`${i+1}. ${s.durationSeconds??''}秒\n画面：${s.visual??''}\n口播：${s.voiceover??''}\n字幕：${s.subtitle??''}\n运镜：${s.camera??''}\n转场：${s.transition??''}`),
    `发布文案：${plan.publishCopy??''}`,`音乐建议：${plan.musicSuggestion??''}`,`配音要求：${plan.performanceDirection??''}`,
    ...(plan.productionTips??[]).map(t=>`${t.category} · ${t.title}：${t.detail}`),
  ].join('\n')).join('\n\n');
}

export function FissionCreativeWorkspace({item,recreationSessionId,productBriefPath,material,sourceLoading,sourceError,busy,onDirtyChange,onDraftChange,onProductSaved,onCreate,onGenerate,onConfirm,onCountChange,notify,onSaveStoryboard,paused=false,progressStale=false,onRetry,confirming=false,confirmationError=''}:Props) {
  const [ready,setReady]=useState({product:false,video:false});
  const [editing,setEditing]=useState(false);
  const [optionsPending,setOptionsPending]=useState(false);
  const [newFact,setNewFact]=useState('');
  const dirty=useRef({product:false,script:false,options:false});
  const productSection=useRef<HTMLDivElement>(null);
  const dirtyHandler=useRef(onDirtyChange);dirtyHandler.current=onDirtyChange;
  const productDirty=useCallback((value:boolean)=>{dirty.current.product=value;dirtyHandler.current(value||dirty.current.script||dirty.current.options);},[]);
  const scriptDirty=useCallback((value:boolean)=>{dirty.current.script=value;dirtyHandler.current(value||dirty.current.product||dirty.current.options);},[]);
  const optionsDirty=useCallback((value:boolean)=>{dirty.current.options=value;setOptionsPending(value);dirtyHandler.current(value||dirty.current.product||dirty.current.script);},[]);
  const output=item.draft.storyboardOutput as StoryboardDetail|undefined;
  const strategies=Array.from({length:item.count},(_,index)=>item.draft.recreationPolicy?.variants[index]??'structure');
  const scriptStrategies=item.storyboardPolicy?.variants;
  const strategyChanged=Boolean(recreationSessionId && (scriptStrategies || output || item.tasks.some(task=>task.stage==='storyboard')) &&
    ((scriptStrategies && scriptStrategies.length!==item.count) || strategies.some((strategy,index)=>strategy!==(scriptStrategies?.[index]??'structure'))));
  const optionsChanged=Boolean(!sameRecreationOptions(item.draft.recreationOptions,item.storyboardOptions)&&(output||item.tasks.some(task=>task.stage==='storyboard')));
  const strategyBlocker=strategyChanged?'版本策略已变化，需重新创作并确认脚本':optionsChanged?'生成设置已变化，需重新创作并确认脚本':'';
  const confirmationBlocker=strategyBlocker||(!item.storyboardToken?(item.readiness||'分镜暂不可确认，请刷新后重试'):'');
  const videoBlockers = [
    ...(editing ? ['脚本有未保存修改'] : []),
    ...(optionsPending ? ['品牌图片尚未选择或正在上传'] : []),
    ...(strategyBlocker ? [strategyBlocker] : []),
    ...(!ready.product ? ['主体资料尚未保存或参考图未就绪'] : []),
    ...(!item.storyboardConfirmed ? ['分镜尚未确认'] : []),
    ...(!item.draft.storyboard || (output?.variants?.length ?? (output ? 1 : 0)) !== item.count ? ['分镜版本尚未齐备'] : []),
    ...(!ready.video ? ['视频生成配置未就绪'] : []),
    ...(sourceLoading ? ['参考素材正在读取'] : []),
    ...(sourceError ? ['参考素材读取失败'] : []),
    ...(progressStale ? ['任务状态待同步'] : []),
    ...(paused ? ['批次已暂停'] : []),
  ];
  const required=item.draft.requiredFacts??[];
  const waiting=item.tasks.find(task=>task.status==='awaiting-confirmation');
  const failedScript=item.tasks.find(task=>task.stage==='storyboard'&&task.status==='failed');
  const pendingFacts=waiting?.missingFacts?.filter(fact=>required.includes(fact))??[];
  const factLocked=busy||item.tasks.some(task=>['queued','running'].includes(task.status)||task.stage==='generate');
  const strategyLocked=factLocked||editing||paused||progressStale||sourceLoading||Boolean(sourceError);
  const addFact=()=>{
    const value=newFact.trim();
    if(!value||required.length>=5||required.includes(value)||factLocked)return;
    onDraftChange({requiredFacts:[...required,value]});setNewFact('');
  };
  const stages: Array<{stage:FissionStage;name:string}> = [
    {stage:'analysis',name:'参考画面理解'},{stage:'transcript',name:'参考视频理解'},
    {stage:'storyboard',name:'新脚本创作'},
  ];
  return <div className="creative-workspace">
    <section className="creative-reference" aria-label="参考素材"><h3>参考素材</h3>
      <OperationProgress active={sourceLoading} title="正在加载参考素材" />
      {sourceError&&<p role="alert" className="form-error">{sourceError}</p>}
      {material&&<div className="creative-reference-media">
        {material.previewUrl?<video controls preload="metadata" poster={material.coverUrl} src={material.previewUrl} aria-label="参考视频" />:material.coverUrl?<img src={material.coverUrl} alt={material.title}/>:null}
        <div><h4>{material.title}</h4><p>{material.creatorName} · {material.platform}</p><p>{material.durationSeconds} 秒</p></div>
      </div>}
    </section>
    <div ref={productSection} tabIndex={-1} aria-label={recreationSessionId ? '主体资料与参考图' : '商品资料与参考图'}>
      <OriginalCreativePanel productId={item.productId??undefined} recreationSessionId={recreationSessionId} productBriefPath={productBriefPath} busy={busy} method={null} operatorMode taskSettings
        onReady={setReady} onProductSaved={onProductSaved} onDirtyChange={productDirty}/>
    </div>
    <RecreationGenerationSettings value={item.draft.recreationOptions??item.generationOptions??fallbackRecreationOptions} disabled={strategyLocked}
      onChange={recreationOptions=>onDraftChange({recreationOptions})} onDirtyChange={optionsDirty}/>
    {recreationSessionId&&<section className="creative-strategies" aria-label="逐版创作策略">
      <h4>逐版创作策略</h4>
      <div className="creative-strategy-grid">{strategies.map((strategy,index)=><label key={index}>
        <span>版本 {index+1} 策略</span>
        <select className="ui-input" aria-label={'版本 '+(index+1)+' 策略'} value={strategy} disabled={strategyLocked} onChange={event=>{
          const next=event.target.value as RecreationStrategy;
          onDraftChange({recreationPolicy:{version:1,variants:strategies.map((value,i)=>i===index?next:value)}});
        }}>{recreationStrategyOptions.map(value=><option key={value} value={value}>{recreationStrategyLabels[value]}</option>)}</select>
      </label>)}</div>
      {strategyBlocker&&<p className="creative-video-blockers" role="status">{strategyBlocker}</p>}
    </section>}
    <section className="fission-stage-activity" aria-labelledby="fission-required-facts">
      <h4 id="fission-required-facts">本次必写卖点（选填）</h4>
      {required.length>0&&<ul>{required.map(fact=><li key={fact}>{fact}{waiting?.missingFacts?.includes(fact)&&' · 待核对'}{' '}
        <button type="button" className="btn outline" aria-label={'删除必写卖点：'+fact} title="删除必写卖点" disabled={factLocked} onClick={()=>onDraftChange({requiredFacts:required.filter(value=>value!==fact)})}><X size={14}/></button></li>)}</ul>}
      <div className="creative-output-actions">
        <input className="ui-input" aria-label="新增必写卖点" maxLength={160} value={newFact} disabled={factLocked||required.length>=5} onChange={e=>setNewFact(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();addFact();}}}/>
        <button type="button" className="btn outline" disabled={factLocked||required.length>=5||!newFact.trim()||required.includes(newFact.trim())} onClick={addFact}><Plus size={16}/>添加卖点</button>
      </div>
      {waiting&&<div role="status"><p>{pendingFacts.length?`以下必写卖点缺少已确认依据：${pendingFacts.join('、')}。补充商品事实或删除该要求后，可继续脚本创作。`:'必写卖点已调整，请确认后继续脚本创作。'}</p>
        <button type="button" className="btn primary" disabled={factLocked||optionsPending||paused||!ready.product||Boolean(sourceError)} onClick={onCreate}><Play size={16}/>确认后继续</button>
      </div>}
    </section>
    {stages.map(({stage,name})=><FissionStageActivity key={stage} stage={stage} displayName={name} stale={progressStale}
      state={{tasks:item.tasks.filter(t=>t.stage===stage),paused}} />)}
    {failedScript&&<div className="creative-output-actions">
      {failedScript.errorCode==='FISSION_PRODUCT_IMAGE_UNAVAILABLE'&&<button type="button" className="btn outline" onClick={()=>productSection.current?.focus()}><Image size={16}/>查看参考图</button>}
      {onRetry&&!strategyChanged&&!optionsChanged&&failedScript.errorCode!=='FISSION_AUDIT_MODEL_NO_VISION'&&<button type="button" className="btn outline" disabled={busy||optionsPending||Boolean(sourceError)} onClick={onRetry}><RotateCcw size={16}/>{failedScript.errorCode==='FISSION_FACT_CHECK_UNAVAILABLE'?'重试审核':'重试脚本'}</button>}
    </div>}
    <AdaptationSummary key={item.id} summary={item.adaptationSummary} needsReview={editing || (Boolean(output) && (!item.storyboardConfirmed || !ready.product))} stale={progressStale}
      onReviewFacts={()=>{ productSection.current?.focus(); productSection.current?.scrollIntoView({block:'start'}); }}/>
    <FissionTasks storyboard={Boolean(item.draft.storyboard&&output)} storyboardDetail={output} operatorMode aiOriginal disabled={busy||optionsPending||sourceLoading||Boolean(sourceError)||!ready.product||progressStale||paused}
      storyboardConfirming={confirming} confirmationError={confirmationError} storyboardWarnings={item.storyboardWarnings}
      targetCount={item.count} onCountChange={onCountChange} storyboardConfirmed={item.storyboardConfirmed} confirmationDisabledReason={confirmationBlocker} onEditingChange={setEditing} onDirtyChange={scriptDirty} validation={item.storyboardValidation} onNotify={notify}
      onStoryboard={onCreate} onStoryboardSave={onSaveStoryboard??(detail=>onDraftChange({storyboardOutput:detail as Record<string,unknown>,storyboard:true}))} onStoryboardConfirm={onConfirm}/>
    {recreationSessionId && output && <RecreationComparison key={'comparison-'+item.id} bundle={output} scriptPolicy={item.storyboardPolicy} position={item.position} notes={[
      ...(editing ? ['脚本有未保存修改 · 对照为已有版本'] : []),
      ...(strategyBlocker ? [strategyBlocker] : []),
      ...((output.variants?.length ?? 1) !== item.count ? ['脚本版本数量与目标不一致'] : []),
      ...(!ready.product ? ['主体资料尚未保存或参考图未就绪'] : []),
      ...(!item.storyboardConfirmed ? ['分镜待确认'] : []),
      ...(item.tasks.some(task=>task.stage==='storyboard' && ['queued','running'].includes(task.status)) ? ['新脚本创作中 · 对照为已有版本'] : []),
      ...(progressStale ? ['任务状态待同步'] : []),
    ]}/>}
    {output&&<div className="creative-output-actions">
      <button className="btn outline" disabled={editing} onClick={()=>void navigator.clipboard.writeText(creativeScriptText(output)).then(()=>notify('新脚本与口播已复制')).catch(()=>notify('复制失败，请使用导出'))}><Copy size={16}/>复制新脚本</button>
      <button className="btn outline" disabled={editing} onClick={()=>saveExport(new Blob([creativeScriptText(output)],{type:'text/plain;charset=utf-8'}),`仿写脚本_素材${item.position+1}.txt`)}><Download size={16}/>导出脚本</button>
      <button className="btn primary" disabled={busy||videoBlockers.length>0} onClick={onGenerate}><Video size={16}/>确认并制作视频</button>
    </div>}
    {output && videoBlockers.length > 0 && <p className="creative-video-blockers" aria-label="视频制作待办">{videoBlockers.join('；')}</p>}
    <FissionStageActivity stage="generate" displayName="视频制作" stale={progressStale}
      state={{tasks:item.tasks.filter(t=>t.stage==='generate'),paused}} />
  </div>;
}
