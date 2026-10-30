import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, ChevronRight, Layers, Pause, Play, Plus, RotateCcw, ScanSearch, Square } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuthSession } from '../../features/auth/auth-session';
import { apiClient } from '../../services/api-client';
import { apiBaseUrl } from '../../services/api-config';
import { fissionBatchApi, type BatchPlan, type BatchStage, type FissionBatch, type FissionBatchItem } from '../../services/fission-batch-api';
import type { PersistedFission, PersistedWorkflow } from '../../app/types';
import type { VideoMaterial } from '../../features/workspace/types';
import { defaultVideoFilters } from '../../services/data/platform-data-client';
import { useVideoMaterialsQuery } from '../../services/data/query-hooks';
import { ContentFissionPage } from './ContentFissionPage';
import { FissionResults } from './FissionResults';
import { saveExport } from '../../services/fission-export';
import './fission-batch.css';

const labels:Record<string,string>={pending:'待准备',missing:'待补充文件',analyzing:'分析中',confirmation:'待确认口播',storyboard:'待分镜',storyboarding:'分镜生成中',
  'storyboard-confirmation':'待确认分镜',ready:'待生成',generating:'生成中',completed:'已完成',partial:'部分完成',failed:'失败'};

type Props={state:PersistedWorkflow;notify:(message:string)=>void};
export function FissionBatchWorkspace({state,notify}:Props) {
  const {session}=useAuthSession(), navigate=useNavigate(), queryClient=useQueryClient();
  const ids=[...new Set(state.selectedVideoIds)], selection=ids.join(',');
  const key=['fission-batch',session?.id,session?.workspaceId,selection];
  const requestKey=useRef(crypto.randomUUID());
  const [activeBatchId,setActiveBatchId]=useState<string>();
  const restored=useQuery({queryKey:[...key,'restore'],queryFn:()=>fissionBatchApi.restore(ids,requestKey.current,state.fission,state.count),enabled:ids.length>0,retry:false});
  const batchId=activeBatchId??restored.data?.id;
  const batchQuery=useQuery({queryKey:[...key,'batch',batchId],queryFn:()=>fissionBatchApi.get(batchId!),enabled:Boolean(batchId),
    refetchInterval:query=>query.state.data?.items.some(i=>i.tasks.some(t=>['queued','running'].includes(t.status)))?2000:5000,retry:false});
  const batch=batchQuery.data??(activeBatchId?undefined:restored.data);
  const [activeId,setActiveId]=useState<string>();
  const [selected,setSelected]=useState<string[]|null>(null);
  const [view,setView]=useState<'current'|'all'>('current');
  const [busy,setBusy]=useState(false), [error,setError]=useState(''),[plan,setPlan]=useState<BatchPlan|null>(null);
  const [saveState,setSaveState]=useState('');
  const [operation,setOperation]=useState<{title:string;stage?:BatchStage}|null>(null);
  const dialogRef=useRef<HTMLElement>(null),cancelRef=useRef<HTMLButtonElement>(null);
  const busyRef=useRef(busy);busyRef.current=busy;
  useEffect(()=>{
    if(!plan)return;
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    cancelRef.current?.focus();
    const onKey=(e:KeyboardEvent)=>{
      if(e.key==='Escape'&&!busyRef.current){e.preventDefault();setPlan(null);}
      if(e.key==='Tab'){
        const buttons=dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
        if(!buttons?.length)return;
        const first=buttons[0],last=buttons[buttons.length-1];
        if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
        else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
      }
    };
    document.addEventListener('keydown',onKey);
    return ()=>{document.removeEventListener('keydown',onKey);if(previous?.isConnected)previous.focus();};
  },[plan?.operationId]);
  const unsavedChild=useRef(false);
  const lastStableKey=useRef('');
  const pending=useRef(new Map<string,Partial<PersistedFission>>());
  const saveChain=useRef<Promise<void>>(Promise.resolve());
  const batchRef=useRef(batch);batchRef.current=batch;
  const [uniformCount,setUniformCount]=useState(1);
  const item=batch?.items.find(i=>i.id===activeId)??batch?.items[0];
  const selectionIds=selected??batch?.items.map(i=>i.id)??[];
  const update=(next:FissionBatch)=>{batchRef.current=next;queryClient.setQueryData([...key,'batch',next.id],next);};
  const flush=async()=>{
    const run=async()=>{
      for(const [id,draft] of [...pending.current]) {
        const current=batchRef.current?.items.find(i=>i.id===id);if(!current||!batchRef.current)return;
        pending.current.delete(id);setSaveState('保存中');
        try {update(await fissionBatchApi.save(batchRef.current.id,current,draft));setSaveState(pending.current.size?'待保存':'已保存');}
        catch(e){pending.current.set(id,{...draft,...pending.current.get(id)});setSaveState('保存失败');throw e;}
      }
    };
    saveChain.current=saveChain.current.catch(()=>undefined).then(run);return saveChain.current;
  };
  const draftChanged=(draft:Partial<PersistedFission>)=>{
    if(!item)return;pending.current.set(item.id,{...pending.current.get(item.id),...draft});setSaveState('待保存');
  };
  const flushRef=useRef(flush);flushRef.current=flush;
  useEffect(()=>{
    if(saveState!=='待保存')return;
    const timer=window.setTimeout(()=>{void flushRef.current().catch(e=>setError(e.message));},600);
    return ()=>window.clearTimeout(timer);
  },[saveState,item?.id]);
  useEffect(()=>()=>{void flushRef.current().catch(()=>undefined);},[]);
  useEffect(()=>{
    const beforeUnload=(e:BeforeUnloadEvent)=>{if(unsavedChild.current||pending.current.size){e.preventDefault();e.returnValue='';}};
    window.addEventListener('beforeunload',beforeUnload);return()=>window.removeEventListener('beforeunload',beforeUnload);
  },[]);
  const perform=async(run:()=>Promise<void>,feedback:{title:string;stage?:BatchStage}={title:'正在保存并同步批次'})=>{
    if(busyRef.current)return;
    busyRef.current=true;setBusy(true);setOperation(feedback);setError('');
    try{await flush();await run();}catch(e){setError(e instanceof Error?e.message:'操作失败');}
    finally{busyRef.current=false;setBusy(false);setOperation(null);}
  };
  const selectItem=(next:string)=>void perform(async()=>{
    if(unsavedChild.current)throw new Error('当前商品资料或口播有未保存修改，请先保存后再切换素材');
    setActiveId(next);setView('current');setSaveState('');
  });
  const prepare=(stage:BatchStage,itemIds=selectionIds)=>void perform(async()=>{
    if(unsavedChild.current)throw new Error('请先保存当前商品资料或口播修改，再提交批量任务');
    if(!batchRef.current||!itemIds.length)return;
    const next=await fissionBatchApi.plan(batchRef.current.id,stage,itemIds,crypto.randomUUID());
    setPlan(next);
  },{stage,title:stage==='prepare'?'正在核对分析素材':stage==='storyboard'?'正在准备分镜任务':stage==='generate'?'正在核对视频生成计划':'正在核对失败任务'});
  const sourceQuery=useQuery({queryKey:[...key,'source',item?.sourceVideoId,item?.productId],
    queryFn:()=>apiClient.videos.getFissionSource(item!.sourceVideoId,[item!.productId]),enabled:Boolean(item?.productId&&item.source?.available),retry:false});
  const productIds=[...new Set(batch?.items.map(i=>i.productId).filter(Boolean)??[])];
  const materialsQuery=useVideoMaterialsQuery({filters:{...defaultVideoFilters,productIds},enabled:productIds.length>0,refetchInterval:5000});
  const outputs:VideoMaterial[]=(materialsQuery.data??[]).flatMap(material=>{
    const owner=batch?.items.find(i=>i.tasks.some(t=>t.stage==='generate'&&t.id===material.generationTaskId));
    const task=owner?.tasks.find(t=>t.id===material.generationTaskId);
    return owner&&task?[{...material,fissionSourceVideoId:owner.sourceVideoId,fissionSourceIndex:owner.position+1,fissionVariant:task.variant,
      title:'素材'+String(owner.position+1).padStart(2,'0')+'_版本'+String(task.variant).padStart(2,'0')+'_'+material.title}]:[];
  });
  const visibleOutputs=view==='all'?outputs:outputs.filter(v=>item?.tasks.some(t=>t.id===v.generationTaskId));
  const boardConfirmed=()=>void perform(async()=>{if(batchRef.current&&item){update(await fissionBatchApi.confirmStoryboard(batchRef.current.id,item));notify('该条分镜已确认');}});
  const setCount=(count:number,targetIds:string[])=>void perform(async()=>{
    if(unsavedChild.current)throw new Error('请先保存当前商品资料或口播修改');
    if(!Number.isSafeInteger(count)||count<1||count>100)throw new Error('每条版数须为1至100的整数');
    for(const id of targetIds){const current=batchRef.current?.items.find(i=>i.id===id);if(current&&batchRef.current&&current.count!==count)update(await fissionBatchApi.save(batchRef.current.id,current,undefined,count));}
  });
  const control=(action:'pause'|'resume'|'stop'|'retry')=>void perform(async()=>{if(batchRef.current)update(await fissionBatchApi.control(batchRef.current.id,action,action==='retry'?selectionIds:undefined));});
  if(!ids.length)return <section className="state-page"><h2>尚未选择短视频素材</h2><button className="btn primary" onClick={()=>navigate('/video-materials')}>选择素材</button></section>;
  if(!batch)return <section className="state-page" role={restored.isError?'alert':undefined}>{restored.isError?restored.error.message:<OperationProgress title="正在恢复裂变批次…" />}{restored.isError&&<div className="inline-actions"><button className="btn outline" onClick={()=>void restored.refetch()}>重试</button><button className="btn primary" onClick={()=>navigate('/video-materials')}>重新选择素材</button></div>}</section>;
  const currentBusy=Boolean(item?.tasks.some(t=>['running','queued'].includes(t.status)));
  const focusedPosition=batch.items.findIndex(i=>i.id===item?.id);
  const taskSnapshot=item?.tasks.filter(t=>t.status==='succeeded').map(t=>t.id).join(':')??'';
  if(!unsavedChild.current)lastStableKey.current=item?item.id+':'+taskSnapshot:'';
  const restoreKey=lastStableKey.current;
  return <div className="fission-batch-workspace">
    <header className="batch-heading"><div><h2>批量裂变工作台</h2><div className="batch-totals"><span>参考素材 <b>{batch.items.length}</b></span><span>计划成片 <b>{batch.planned}</b></span><span>已完成 <b>{batch.completed}</b></span><span>失败 <b>{batch.items.filter(i=>i.state==='failed').length}</b></span></div></div>
      <button className="btn outline" onClick={()=>void perform(async()=>{if(unsavedChild.current)throw new Error('请先保存商品资料或口播修改');navigate('/video-materials');})}>更换素材</button></header>
    <section className="batch-sources" aria-label="批次素材">
      <div className="batch-selection"><label><input type="checkbox" checked={selectionIds.length===batch.items.length} onChange={e=>setSelected(e.target.checked?batch.items.map(i=>i.id):[])} />全选</label>
        <label>统一版数<input type="number" min={1} max={100} value={uniformCount} onChange={e=>setUniformCount(Number(e.target.value))} /></label><button className="btn outline small" disabled={busy||!selectionIds.length} onClick={()=>setCount(uniformCount,selectionIds)}>应用到所选</button></div>
      <div className="batch-source-list">{batch.items.map(i=><article key={i.id} className={'batch-source-item'+(i.id===item?.id?' active':'')}>
        <input type="checkbox" aria-label={'选择素材'+(i.position+1)} checked={selectionIds.includes(i.id)} onChange={e=>setSelected(e.target.checked?[...selectionIds,i.id]:selectionIds.filter(id=>id!==i.id))} />
        <button className="batch-source-open" onClick={()=>selectItem(i.id)} disabled={busy} aria-current={i.id===item?.id?'true':undefined}>
          <span className="batch-source-number">{i.position+1}</span>{Boolean(i.source?.metadata?.coverAssetId)&&<img className="batch-source-cover" loading="lazy" src={apiBaseUrl+'/api/v1/video-materials/'+i.sourceVideoId+'/cover'} alt="" onError={e=>{e.currentTarget.hidden=true;}}/>}<span><strong>{i.source?.title||'素材不可读取'}</strong><small>{i.source?.productName||'未关联商品'}</small></span></button>
        <span className={'batch-state '+i.state}>{labels[i.state]??i.state}</span><span className="batch-count">{i.completed}/{i.count} 版</span>
      </article>)}</div>
      <label className="batch-mobile-source">当前素材<select value={item?.id} onChange={e=>selectItem(e.target.value)}>{batch.items.map(i=><option value={i.id} key={i.id}>{i.position+1}. {i.source?.title} · {labels[i.state]}</option>)}</select></label>
      {item&&<label className="batch-mobile-include"><input type="checkbox" checked={selectionIds.includes(item.id)} onChange={e=>setSelected(e.target.checked?[...selectionIds,item.id]:selectionIds.filter(id=>id!==item.id))}/>将当前素材纳入批量操作</label>}
    </section>
    <OperationProgress active={Boolean(operation)&&!plan} title={operation?.title??''} />
    <OperationProgress active={!busy&&['保存中','待保存'].includes(saveState)} title="正在保存裂变配置" />
    <div className="batch-toolbar" aria-label="批量操作">
      {(batch.stopped||batch.completed===batch.planned)&&<button className="btn outline" disabled={busy} onClick={()=>void perform(async()=>{
        const next=await fissionBatchApi.restore(ids,crypto.randomUUID(),undefined,undefined,true);update(next);setActiveBatchId(next.id);setActiveId(undefined);setSelected(null);setPlan(null);
      })}><Plus size={16}/>新建批次</button>}
      <button className="btn outline" disabled={busy||batch.paused||batch.stopped||!selectionIds.length} onClick={()=>prepare('prepare')}><ScanSearch size={16} />批量分析</button>
      <button className="btn outline" disabled={busy||batch.paused||batch.stopped||!selectionIds.length} onClick={()=>prepare('storyboard')}><Layers size={16} />生成所选分镜</button>
      <button className="btn primary" disabled={busy||batch.paused||batch.stopped||!selectionIds.length} onClick={()=>prepare('generate')}><Play size={16} />确认批量生成</button>
      <button className="btn outline" disabled={busy||batch.stopped} onClick={()=>control(batch.paused?'resume':'pause')}>{batch.paused?<Play size={16}/>:<Pause size={16}/ >}{batch.paused?'恢复派发':'暂停后续'}</button>
      <button className="btn outline" disabled={busy||batch.stopped||batch.paused} onClick={()=>prepare('retry')}><RotateCcw size={16}/>重试失败项</button>
      <button className="btn outline" disabled={busy||batch.stopped} onClick={()=>{if(window.confirm('停止尚未启动的任务？已提交的生成仍会继续并保留结果。'))control('stop');}}><Square size={15}/>停止后续</button>
    </div>
    {batch.paused&&<p role="status">已暂停后续派发，已提交的任务仍会继续。</p>}{batch.stopped&&<p role="status">批次已停止派发，已提交的任务和结果保留。</p>}
    {(error||batchQuery.isError)&&<div className="form-error" role="alert">{error||batchQuery.error?.message}<button className="btn outline small" onClick={()=>void perform(async()=>{await batchQuery.refetch();})}>重新读取</button></div>}
    <div className="batch-current"><div className="batch-current-nav"><button className="icon-btn" title="上一条素材" aria-label="上一条素材" disabled={focusedPosition<=0||busy} onClick={()=>selectItem(batch.items[focusedPosition-1].id)}><ChevronLeft size={18}/></button><strong>当前素材 {focusedPosition+1}/{batch.items.length}</strong><button className="icon-btn" title="下一条素材" aria-label="下一条素材" disabled={focusedPosition>=batch.items.length-1||busy} onClick={()=>selectItem(batch.items[focusedPosition+1].id)}><ChevronRight size={18}/></button><span role="status">{saveState}</span></div>
    </div>
    {item&&<ContentFissionPage key={restoreKey} count={item.count} approved={false} persistedFission={item.draft} productId={item.productId} videoId={item.sourceVideoId}
      sourceMaterial={sourceQuery.data?.material} sourceLoading={sourceQuery.isPending&&Boolean(item.source?.available)} sourceError={item.source?.available?sourceQuery.error?.message??'':'原视频文件缺失，请返回素材页补充文件'}
      generatedMaterials={[]} onFissionChange={draftChanged} onDraftChange={draftChanged} onUnsavedChange={dirty=>{unsavedChild.current=dirty;}} onCountChange={count=>setCount(count,[item.id])} onApprovedChange={()=>undefined} onNotify={notify} onPushToAdflow={()=>undefined}
      batchActions={{pendingStage:busy?operation?.stage:undefined,busy:currentBusy||busy||batch.paused||batch.stopped,tasks:item.tasks,paused:batch.paused,storyboardConfirmed:item.storyboardConfirmed,saveStoryboard:(detail)=>draftChanged({storyboardOutput:detail as unknown as Record<string, unknown>,storyboard:true}),confirmStoryboard:boardConfirmed,analyze:()=>prepare('prepare',[item.id]),storyboard:()=>prepare('storyboard',[item.id]),generate:()=>prepare('generate',[item.id])}} />}
    <div className="batch-result-tabs" role="tablist" aria-label="成片范围"><button role="tab" aria-selected={view==='current'} onClick={()=>setView('current')}>当前素材结果</button><button role="tab" aria-selected={view==='all'} onClick={()=>setView('all')}>全部成片 ({outputs.length})</button></div>
    <FissionResults results={[]} serverMode generatedMaterials={visibleOutputs} onNotify={notify} onPush={()=>undefined} onExportJson={()=>{const blob=new Blob([JSON.stringify(visibleOutputs,null,2)],{type:'application/json'});saveExport(blob,'批次素材.json');}} />
    {plan&&<div className="batch-modal-backdrop"><section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="batch-plan-title" className="batch-plan-dialog"><h3 id="batch-plan-title">{plan.stage==='retry'?'确认恢复失败任务':plan.stage==='generate'?'确认批量视频生成':plan.stage==='storyboard'?'确认分镜生成':'确认素材分析'}</h3>
      <dl><div><dt>本次素材</dt><dd>{new Set(plan.specs.map(s=>s.itemId)).size} 条</dd></div><div><dt>{plan.stage==='generate'?'成片总数':'阶段任务'}</dt><dd>{plan.stage==='generate'?plan.total:plan.specs.length}</dd></div>{plan.stage==='generate'&&<div><dt>每条时长</dt><dd>{plan.durationSeconds} 秒</dd></div>}{plan.available!==null&&<><div><dt>最多预占算力</dt><dd>{plan.maxCredits} 点</dd></div><div><dt>当前可用</dt><dd>{plan.available} 点</dd></div></>}</dl>
      <ul>{[...new Set(plan.specs.map(s=>s.itemId))].map(id=><li key={id}>素材 {(batch.items.find(i=>i.id===id)?.position??0)+1}：{plan.stage==='generate'?plan.specs.filter(s=>s.itemId===id).length+' 版':batch.items.find(i=>i.id===id)?.source?.title}</li>)}</ul>
      {plan.skipped.length>0&&<div className="batch-plan-skipped"><strong>未纳入本次</strong>{plan.skipped.map(s=><p key={s.itemId}>素材 {(batch.items.find(i=>i.id===s.itemId)?.position??0)+1}：{s.reason}</p>)}</div>}
      <OperationProgress active={busy} title="正在提交并启动批次任务" />
      <footer><button ref={cancelRef} className="btn outline" disabled={busy} onClick={()=>setPlan(null)}>取消</button><button className="btn primary" disabled={busy||!plan.specs.length} onClick={()=>void perform(async()=>{update(await fissionBatchApi.commit(batch.id,plan.operationId));setPlan(null);notify('已确认并加入批次队列');})}><Check size={16}/>{busy?'提交中…':'确认并开始'}</button></footer>
    </section></div>}
  </div>;
}
