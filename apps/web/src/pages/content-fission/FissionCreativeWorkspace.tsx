import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Copy, Download, Image, Play, Plus, RotateCcw, Video, X } from 'lucide-react';
import type { PersistedFission, RecreationStrategy } from '../../app/types';
import type { VideoMaterial } from '../../features/workspace/types';
import type { FissionBatchItem } from '../../services/fission-batch-api';
import type { StoryboardSaveResult } from '../../services/storyboard-validation';
import { saveExport } from '../../services/fission-export';
import { OperationProgress } from '../../components/OperationProgress';
import { OriginalCreativePanel } from './OriginalCreativePanel';
import { FissionValidationModal } from './FissionValidationModal';
import { FissionTasks, type StoryboardDetail } from './FissionTasks';
import { FissionStageActivity, type FissionStage } from './FissionStageActivity';
import { AdaptationSummary } from './AdaptationSummary';
import { RecreationComparison } from './RecreationComparison';
import { recreationStrategyLabels, recreationStrategyOptions } from './recreation-strategies';
import { RecreationGenerationSettings } from './RecreationGenerationSettings';
import { fallbackRecreationOptions, sameRecreationOptions } from './recreation-options';
import { ComprehensivePromptPanel } from './ComprehensivePromptPanel';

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
  const factInput=useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(()=>{
    const input=factInput.current;
    if(!input)return;
    const resize=()=>{input.style.height='auto';input.style.height=`${input.scrollHeight+2}px`;};
    resize();
    let width=input.getBoundingClientRect().width;
    const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(()=>{
      const nextWidth=input.getBoundingClientRect().width;
      if(nextWidth!==width){width=nextWidth;resize();}
    });
    observer?.observe(input);
    return()=>observer?.disconnect();
  },[newFact]);
  const [productReminder,setProductReminder]=useState('');
  const dirty=useRef({product:false,script:false,options:false,facts:false,prompt:false});
  const productSection=useRef<HTMLDivElement>(null);
  const dirtyHandler=useRef(onDirtyChange);dirtyHandler.current=onDirtyChange;
  const productDirty=useCallback((value:boolean)=>{dirty.current.product=value;dirtyHandler.current(Object.values(dirty.current).some(Boolean));},[]);
  const scriptDirty=useCallback((value:boolean)=>{dirty.current.script=value;dirtyHandler.current(Object.values(dirty.current).some(Boolean));},[]);
  const optionsDirty=useCallback((value:boolean)=>{dirty.current.options=value;setOptionsPending(value);dirtyHandler.current(Object.values(dirty.current).some(Boolean));},[]);
  const promptDirty=useCallback((value:boolean)=>{dirty.current.prompt=value;dirtyHandler.current(Object.values(dirty.current).some(Boolean));},[]);
  const changeFact=(value:string)=>{setNewFact(value);dirty.current.facts=Boolean(value.trim());dirtyHandler.current(Object.values(dirty.current).some(Boolean));};
  const pendingFactBlocker=newFact.trim()?'卖点尚未添加，请先添加卖点或清空输入，再继续创作。':'';
  const checkPendingFacts=()=>{if(!pendingFactBlocker)return false;notify(pendingFactBlocker);factInput.current?.focus();factInput.current?.scrollIntoView?.({block:'center'});return true;};
  const output=item.draft.storyboardOutput as StoryboardDetail|undefined;
  const generatedBrief=output?.comprehensiveBrief,editedBrief=item.draft.comprehensiveBrief;
  const comprehensiveBrief=editedBrief&&(!generatedBrief||editedBrief.fingerprint===generatedBrief.fingerprint)?editedBrief:generatedBrief;
  const strategies=Array.from({length:item.count},(_,index)=>item.draft.recreationPolicy?.variants[index]??'structure');
  const scriptStrategies=item.storyboardPolicy?.variants;
  const strategyChanged=Boolean(recreationSessionId && (scriptStrategies || output || item.tasks.some(task=>task.stage==='storyboard')) &&
    ((scriptStrategies && scriptStrategies.length!==item.count) || strategies.some((strategy,index)=>strategy!==(scriptStrategies?.[index]??'structure'))));
  const optionsChanged=Boolean(!sameRecreationOptions(item.draft.recreationOptions,item.storyboardOptions)&&(output||item.tasks.some(task=>task.stage==='storyboard')));
  const strategyBlocker=strategyChanged?'版本策略已变化，需重新创作并确认脚本':optionsChanged?'生成设置已变化，需重新创作并确认脚本':'';
  const subject=recreationSessionId?'主体资料':'商品资料';
  const productBlocker=!ready.product?`请先确认并保存${subject}，再生成分镜脚本。资料区如有未保存修改，请点击“确认并保存${subject}”；参考图未就绪时，请先补充参考图。`:'';
  const requestCreate=()=>{
    if(dirty.current.prompt){notify('综合提示词有未保存修改，请先保存');return;}
    if(checkPendingFacts())return;
    if(productBlocker){setProductReminder(productBlocker);return;}
    onCreate();
  };
  const confirmationBlocker=pendingFactBlocker||strategyBlocker||(!item.storyboardToken?(item.readiness||'分镜暂不可确认，请刷新后重试'):'')||productBlocker;
  const videoBlockers = [
    ...(pendingFactBlocker ? [pendingFactBlocker] : []),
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
  const scriptBudgetExhausted=failedScript?.errorCode==='CREATIVE_REQUEST_BUDGET_EXHAUSTED';
  const auditFailed=Boolean(failedScript?.errorCode&&['FISSION_FACT_CHECK_UNAVAILABLE','FISSION_AUDIT_FORMAT_INVALID','FISSION_AUDIT_RECOVERY_EXHAUSTED'].includes(failedScript.errorCode));
  const factLocked=busy||item.tasks.some(task=>['queued','running'].includes(task.status)||task.stage==='generate');
  const strategyLocked=factLocked||editing||paused||progressStale||sourceLoading||Boolean(sourceError);
  const pendingFacts=[...new Set(newFact.split(/\r?\n/).map(value=>value.trim()).filter(Boolean))].filter(value=>!required.includes(value));
  const factError=pendingFacts.some(value=>value.length>160)?'每条卖点最多 160 字，请缩短后再添加。':required.length+pendingFacts.length>5?'最多添加 5 条卖点，请合并或减少后再添加。':'';
  const addFact=()=>{
    if(!newFact.trim()||factLocked)return;
    if(factError){notify(factError);factInput.current?.focus();return;}
    if(pendingFacts.length)onDraftChange({requiredFacts:[...required,...pendingFacts]});
    changeFact('');
  };
  const stages: Array<{stage:FissionStage;name:string}> = [
    {stage:'analysis',name:'参考画面理解'},{stage:'transcript',name:'参考视频理解'},
    {stage:'storyboard',name:auditFailed?'成稿审核':'新脚本创作'},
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
      {required.length>0&&<ul className="creative-required-facts">{required.map(fact=><li key={fact}><span>{fact}</span>
        <button type="button" className="btn outline" aria-label={'删除必写卖点：'+fact} title="删除必写卖点" disabled={factLocked} onClick={()=>onDraftChange({requiredFacts:required.filter(value=>value!==fact)})}><X size={14}/></button></li>)}</ul>}
      <div className="creative-output-actions creative-required-fact-editor">
        <textarea ref={factInput} className="ui-input" aria-label="新增必写卖点" aria-describedby={newFact.trim()?'pending-required-facts':undefined} aria-invalid={Boolean(factError)} rows={3} value={newFact} disabled={factLocked||required.length>=5} onChange={e=>changeFact(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();addFact();}}}/>
        <button type="button" className="btn outline" disabled={factLocked||required.length>=5||!newFact.trim()} onClick={addFact}><Plus size={16}/>添加卖点</button>
      </div>
      {newFact.trim()&&<p id="pending-required-facts" role={factError?'alert':'status'} className={factError?'form-error':''}>{factError||pendingFactBlocker}</p>}
      {waiting&&<div role="status"><p>此前的卖点匹配检查已停止。本次要求已保留，可继续创作；具体参数、交易信息和效果承诺仍按商品依据审核。</p>
        <button type="button" className="btn primary" disabled={factLocked||optionsPending||paused||Boolean(sourceError)} onClick={requestCreate}><Play size={16}/>按本次要求继续创作</button>
      </div>}
    </section>
    {stages.map(({stage,name})=><FissionStageActivity key={stage} stage={stage} displayName={name} stale={progressStale}
      state={{tasks:item.tasks.filter(t=>t.stage===stage),paused}} />)}
    {scriptBudgetExhausted&&<p role="status" className="fission-stage-detail">该任务的自动修复额度已用完，直接重试不会恢复额度。已保留检查点；重新创作将使用当前已保存资料和最新策略，确认后才会提交新的脚本任务，可能产生新的模型费用。</p>}
    {failedScript&&<div className="creative-output-actions">
      {item.draftRecoveryAvailable&&!scriptBudgetExhausted&&<button type="button" className="btn outline" disabled={strategyLocked} onClick={requestCreate}><RotateCcw size={16}/>使用新流程重新创作</button>}
      {scriptBudgetExhausted&&<button type="button" className="btn outline" disabled={busy||optionsPending||sourceLoading||Boolean(sourceError)||paused||progressStale} onClick={requestCreate}><RotateCcw size={16}/>重新创作脚本</button>}
      {failedScript.errorCode==='FISSION_PRODUCT_IMAGE_UNAVAILABLE'&&<button type="button" className="btn outline" onClick={()=>productSection.current?.focus()}><Image size={16}/>查看参考图</button>}
      {onRetry&&!item.draftRecoveryAvailable&&!scriptBudgetExhausted&&!strategyChanged&&!optionsChanged&&failedScript.errorCode!=='FISSION_AUDIT_MODEL_NO_VISION'&&<button type="button" className="btn outline" disabled={busy||optionsPending||Boolean(sourceError)} onClick={()=>{if(!checkPendingFacts())onRetry();}}><RotateCcw size={16}/>{auditFailed?'重试审核':'重试脚本'}</button>}
    </div>}
    <AdaptationSummary key={item.id} summary={item.adaptationSummary} needsReview={editing || (Boolean(output) && (!item.storyboardConfirmed || !ready.product))} stale={progressStale}
      onReviewFacts={()=>{ productSection.current?.focus(); productSection.current?.scrollIntoView({block:'start'}); }}/>
    {comprehensiveBrief&&<ComprehensivePromptPanel value={comprehensiveBrief}
      disabled={strategyLocked} onDirtyChange={promptDirty}
      onSave={value=>{onDraftChange({comprehensiveBrief:value});notify('提示词修改已加入保存队列，下次创作使用修改后的版本');}}
      onReintegrate={()=>{
        if(checkPendingFacts())return;
        if(productBlocker){setProductReminder(productBlocker);return;}
        onDraftChange({comprehensiveBrief:null,comprehensivePromptRevision:(item.draft.comprehensivePromptRevision??0)+1});
        onCreate();
      }}/>}
    <FissionTasks storyboard={Boolean(item.draft.storyboard&&output)} storyboardDetail={output} operatorMode aiOriginal disabled={busy||optionsPending||sourceLoading||Boolean(sourceError)||progressStale||paused}
      storyboardDisabledReason={productBlocker} onBlocked={setProductReminder}
      storyboardConfirming={confirming} confirmationError={confirmationError} storyboardWarnings={item.storyboardWarnings}
      targetCount={item.count} onCountChange={onCountChange} storyboardConfirmed={item.storyboardConfirmed} confirmationDisabledReason={confirmationBlocker} onEditingChange={setEditing} onDirtyChange={scriptDirty} validation={item.storyboardValidation} onNotify={notify}
      onStoryboard={requestCreate} onStoryboardSave={onSaveStoryboard??(detail=>onDraftChange({storyboardOutput:detail as Record<string,unknown>,storyboard:true}))} onStoryboardConfirm={()=>{if(!checkPendingFacts())onConfirm();}}/>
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
    <FissionValidationModal message={productReminder} closeLabel={`去保存确认${subject}`} returnFocusRef={productSection}
      onClose={()=>{setProductReminder('');productSection.current?.scrollIntoView?.({block:'start',behavior:'smooth'});}}/>
  </div>;
}
