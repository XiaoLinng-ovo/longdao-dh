import { useFailureState } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronLeft, ChevronRight, History, Layers, Pause, Play, Plus, RotateCcw, Square } from 'lucide-react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useAuthSession } from '../../features/auth/auth-session';
import { apiClient } from '../../services/api-client';
import { apiBaseUrl } from '../../services/api-config';
import { createFissionBatchClient, type BatchPlan, type BatchStage, type FissionBatch, type FissionBatchItem } from '../../services/fission-batch-api';
import {creationEntryRequestKey} from '../../services/creation-entry';
import type { PersistedFission, PersistedWorkflow } from '../../app/types';
import type { VideoMaterial } from '../../features/workspace/types';
import { registerWorkflowLeaveGuard } from '../../services/workflow-leave-guard';
import { FissionCreativeWorkspace } from './FissionCreativeWorkspace';
import type { StoryboardDetail } from './FissionTasks';
import { storyboardSaveError } from '../../services/storyboard-save-error';
import { recreationStrategyLabels } from './recreation-strategies';
import { FissionResults } from './FissionResults';
import { FissionPartialClips } from './FissionPartialClips';
import { saveExport } from '../../services/fission-export';
import { CreationHistoryEntry } from '../creation-history/CreationHistoryEntry';
import { CreationAttemptHistory } from '../creation-history/CreationAttemptHistory';
import { creationPath } from '../../services/creation-history-api';
import './fission-batch.css';
import { watchGenerationArchive } from '../../app/useGenerationArchiveNotifications';
import { useGlobalStore } from '../../app/providers/global-store';

const labels:Record<string,string>={pending:'待创作',missing:'待补充文件',analyzing:'参考理解中',confirmation:'待创作',storyboard:'待创作',storyboarding:'新脚本生成中',
  'fact-confirmation':'待确认卖点','storyboard-confirmation':'待确认分镜',ready:'待生成',generating:'生成中',completed:'已完成',partial:'部分完成',failed:'失败'};

type Props={state:PersistedWorkflow;notify:(message:string)=>void;recreationMode?:boolean;onChangeSource?:(batch:FissionBatch)=>void};
export function FissionBatchWorkspace({state,notify,recreationMode:requestedRecreationMode=false,onChangeSource}:Props) {
  const {session}=useAuthSession(), navigate=useNavigate(), queryClient=useQueryClient();
  const location=useLocation();
  const fissionBatchApi=useMemo(()=>createFissionBatchClient(session?{userId:session.id,workspaceId:session.workspaceId}:undefined),[session?.id,session?.workspaceId]);
  const workspaceId=useGlobalStore(store=>store.currentWorkspace?.id);
  const archiveScope=JSON.stringify([session?.id,session?.workspaceId,workspaceId]);
  const {batchId:routeBatchId}=useParams<{batchId:string}>();
  const selectedSessionId=requestedRecreationMode?state.recreationSessionId:undefined;
  const ids=[...new Set(requestedRecreationMode?state.recreationSelectedVideoIds??[]:state.selectedVideoIds)], selection=ids.join(',');
  const [entryKey]=useState(location.key);
  const key=['fission-batch',session?.id,session?.workspaceId,routeBatchId??selectedSessionId??'',routeBatchId?'':selection,routeBatchId?'':entryKey];
  const [requestKey]=useState(()=>creationEntryRequestKey(JSON.stringify([session?.id,session?.workspaceId]),entryKey,ids,selectedSessionId));
  const restartKey=useRef<string|null>(null);
  const pending=useRef(new Map<string,Partial<PersistedFission>>());
  const restored=useQuery({queryKey:[...key,'create'],queryFn:()=>fissionBatchApi.create(ids,requestKey,selectedSessionId),enabled:!routeBatchId&&ids.length>0&&Boolean(session)&&(!requestedRecreationMode||Boolean(selectedSessionId)),retry:false,refetchOnWindowFocus:false,refetchOnReconnect:false,staleTime:Infinity});
  const batchId=routeBatchId??restored.data?.id;
  const batchQuery=useQuery({queryKey:[...key,'batch',batchId],queryFn:()=>fissionBatchApi.get(batchId!),enabled:Boolean(batchId),
    refetchInterval:query=>query.state.data?.items.some(i=>i.tasks.some(t=>['queued','running'].includes(t.status)))?2000:5000,
    refetchIntervalInBackground:true,refetchOnWindowFocus:'always',retry:false});
  const observedTasks=useRef<{batchId?:string;statuses:Map<string,string>}>({statuses:new Map()});
  useEffect(()=>{
    const snapshot=batchQuery.data;
    if(!snapshot)return;
    const previous=observedTasks.current;
    for(const entry of snapshot.items)for(const task of entry.tasks){
      const before=previous.batchId===snapshot.id?previous.statuses.get(task.id):undefined;
      const newTask=previous.batchId===snapshot.id&&!before;
      if(task.stage==='generate'&&!before&&(['queued','running'].includes(task.status)||newTask))watchGenerationArchive(task.id,archiveScope,newTask);
      if(before&&before!==task.status&&(task.status==='failed'||task.status==='awaiting-confirmation')){
        notify(`素材 ${entry.position+1}：${task.error||'任务失败，请重试失败项'}`);
      }
    }
    observedTasks.current={batchId:snapshot.id,statuses:new Map(snapshot.items.flatMap(i=>i.tasks.map(t=>[t.id,t.status] as const)))};
  },[batchQuery.data,notify,archiveScope]);
  const rawBatch=batchQuery.data??restored.data;
  const recreationSessionId=rawBatch?.recreationSessionId??selectedSessionId;
  const recreationMode=Boolean(recreationSessionId)||requestedRecreationMode;
  const canonicalPath=rawBatch?creationPath(rawBatch.id,rawBatch.recreationSessionId?'recreation':'product'):undefined;
  useEffect(()=>{
    if(canonicalPath&&location.pathname!==canonicalPath)navigate(canonicalPath,{replace:true});
  },[canonicalPath,location.pathname,navigate]);
  const batch=rawBatch?{...rawBatch,items:rawBatch.items.map(i=>{
    const draft=pending.current.get(i.id);
    return draft?{...i,draft:{...i.draft,...draft},storyboardConfirmed:false}:i;
  })}:undefined;
  const [activeId,setActiveId]=useState<string|undefined>(()=>new URLSearchParams(location.search).get('itemId')??undefined);
  useEffect(()=>{const id=new URLSearchParams(location.search).get('itemId');if(id&&batchQuery.data?.items.some(item=>item.id===id))setActiveId(id);},[location.search,batchQuery.data?.id]);
  const [selected,setSelected]=useState<string[]|null>(null);
  const [batchActionsOpen,setBatchActionsOpen]=useState(false);
  const [planNotice,setPlanNotice]=useState('');
  const batchActionsRef=useRef<HTMLDivElement>(null),batchActionsButtonRef=useRef<HTMLButtonElement>(null);
  const batchActionsId=useId();
  useEffect(()=>{
    if(!batchActionsOpen)return;
    const closeOutside=(event:PointerEvent)=>{if(event.target instanceof Node&&!batchActionsRef.current?.contains(event.target))setBatchActionsOpen(false);};
    const closeOnEscape=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){setBatchActionsOpen(false);batchActionsButtonRef.current?.focus();}
    };
    document.addEventListener('pointerdown',closeOutside);
    document.addEventListener('keydown',closeOnEscape);
    return ()=>{document.removeEventListener('pointerdown',closeOutside);document.removeEventListener('keydown',closeOnEscape);};
  },[batchActionsOpen]);
  useEffect(()=>{setBatchActionsOpen(false);},[batchId]);
  const [view,setView]=useState<'current'|'all'>('current');
  const [busy,setBusy]=useState(false), [error,setError]=useFailureState('批量裂变操作', true),[plan,setPlan]=useState<BatchPlan|null>(null);
  const [saveState,setSaveState]=useState('');
  const [draftSaveError,setDraftSaveError]=useState('');
  const [confirmingItemId,setConfirmingItemId]=useState<string|null>(null);
  const [confirmationError,setConfirmationError]=useState<{itemId:string;message:string}|null>(null);
  const scriptSaving=useRef(false);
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
        setSaveState('保存中');
        try {
          const saved=await fissionBatchApi.save(batchRef.current.id,current,draft);
          if(pending.current.get(id)===draft)pending.current.delete(id);
          await queryClient.cancelQueries({queryKey:[...key,'batch',saved.id],exact:true});
          update(saved);setDraftSaveError('');setSaveState(pending.current.size?'待保存':'已保存');
        }
        catch(e){pending.current.set(id,{...draft,...pending.current.get(id)});setSaveState('保存失败');setDraftSaveError(storyboardSaveError(e));throw e;}
      }
    };
    saveChain.current=saveChain.current.catch(()=>undefined).then(run);return saveChain.current;
  };
  const draftChanged=(draft:Partial<PersistedFission>)=>{
    if(!item)return;
    pending.current.set(item.id,{...pending.current.get(item.id),...draft});
    const current=batchRef.current;
    if(current)update({...current,items:current.items.map(i=>i.id===item.id?{...i,draft:{...i.draft,...draft},storyboardConfirmed:false}:i)});
    setSaveState('待保存');
    setDraftSaveError('');
  };
  const saveStoryboard=async(detail:StoryboardDetail)=>{
    if(scriptSaving.current)throw new Error('脚本正在保存，请稍候');
    scriptSaving.current=true;setDraftSaveError('');
    try {
      await flush();
      const current=batchRef.current?.items.find(value=>value.id===item?.id);
      if(!batchRef.current||!current)throw new Error('当前素材已不存在，请检查任务');
      setSaveState('保存中');
      const saved=await fissionBatchApi.save(batchRef.current.id,current,{storyboard:true,storyboardOutput:detail as Record<string,unknown>});
      await queryClient.cancelQueries({queryKey:[...key,'batch',saved.id],exact:true});
      update(saved);
      const next=saved.items.find(value=>value.id===current.id);
      const readiness=next?.storyboardToken?'':next?.readiness||'分镜暂不可确认，请核对资料';
      setSaveState(readiness?'已保存 · 待调整':'已保存 · 待确认');
      return {validation:next?.storyboardValidation,readiness};
    } catch(cause) {setSaveState('保存失败');throw cause;}
    finally {scriptSaving.current=false;}
  };
  const flushRef=useRef(flush);flushRef.current=flush;
  useEffect(()=>registerWorkflowLeaveGuard(async()=>{
    if(unsavedChild.current||scriptSaving.current)throw new Error('当前资料或脚本有未保存修改，请先保存再离开');
    await flushRef.current();
  }),[]);
  useEffect(()=>{
    if(saveState!=='待保存')return;
    const timer=window.setTimeout(()=>{void flushRef.current().catch(e=>setError(e.message));},600);
    return ()=>window.clearTimeout(timer);
  },[saveState,item?.id]);
  useEffect(()=>()=>{void flushRef.current().catch(()=>undefined);},[]);
  useEffect(()=>{
    const beforeUnload=(e:BeforeUnloadEvent)=>{if(unsavedChild.current||scriptSaving.current||pending.current.size){e.preventDefault();e.returnValue='';}};
    window.addEventListener('beforeunload',beforeUnload);return()=>window.removeEventListener('beforeunload',beforeUnload);
  },[]);
  const perform=async(run:()=>Promise<void>,feedback:{title:string;stage?:BatchStage}={title:'正在保存并同步批次'})=>{
    if(busyRef.current)return;
    if(scriptSaving.current){setError('脚本正在保存，请稍候');return;}
    busyRef.current=true;setBusy(true);setOperation(feedback);setError('');
    try{await flush();await run();}catch(e){setError(e instanceof Error?e.message:'操作失败');}
    finally{busyRef.current=false;setBusy(false);setOperation(null);}
  };
  const restart=()=>{
    if(!batch||!window.confirm('使用相同素材重新开始独立创作？不会自动启动生成，旧任务和成果会保留，正在运行的任务会继续执行。'))return;
    void perform(async()=>{
      if(unsavedChild.current)throw new Error('当前有未保存修改，请先保存');
      const key=restartKey.current??crypto.randomUUID();restartKey.current=key;
      const next=await fissionBatchApi.create(batch.items.map(i=>i.sourceVideoId),key,recreationSessionId);
      restartKey.current=null;setSelected(null);setActiveId(undefined);setView('current');setPlan(null);setSaveState('');setUniformCount(1);
      navigate(creationPath(next.id,next.recreationSessionId?'recreation':'product'));
    },{title:'正在创建新创作'});
  };
  const selectItem=(next:string)=>void perform(async()=>{
    if(unsavedChild.current)throw new Error(`当前${recreationMode?'复刻资料':'商品资料'}或脚本有未保存修改，请先保存后再切换素材`);
    setActiveId(next);setView('current');setSaveState('');
  });
  const prepare=(stage:BatchStage,itemIds=selectionIds)=>void perform(async()=>{
    setPlanNotice('');
    if(unsavedChild.current)throw new Error(`请先保存当前${recreationMode?'复刻资料':'商品资料'}或脚本修改，再提交批量任务`);
    if(!batchRef.current||!itemIds.length)return;
    const targets=batchRef.current.items.filter(i=>itemIds.includes(i.id));
    const retryVideos=stage==='generate'&&targets.every(i=>Array.from({length:i.count},(_,v)=>v+1).every(v=>i.tasks.some(t=>t.stage==='generate'&&(t.variant===v||t.variant===0))))&&targets.some(i=>i.tasks.some(t=>t.stage==='generate'&&t.status==='failed'));
    let next=await fissionBatchApi.plan(batchRef.current.id,retryVideos?'retry':stage,itemIds,crypto.randomUUID());
    if(stage==='retry'&&!next.specs.length&&next.skipped.length>0&&next.skipped.every(entry=>entry.recoveryStage==='create')) {
      next=await fissionBatchApi.plan(batchRef.current.id,'create',next.skipped.map(entry=>entry.itemId),crypto.randomUUID());
      setPlanNotice('参考文件或商品资料已更新，旧脚本任务不能直接续跑。本次将使用最新已保存资料重新创作脚本，确认后才会开始；不会自动制作视频。');
    }
    if(!next.specs.length){
      setPlan(null);
      throw new Error(next.skipped.map(s=>`素材 ${(batchRef.current!.items.find(i=>i.id===s.itemId)?.position??0)+1}：${s.reason}`).join('；')||'没有可提交的任务。已有任务请查看进度，失败任务请使用重试失败项。');
    }
    if(batchActionsOpen){setBatchActionsOpen(false);batchActionsButtonRef.current?.focus();}
    setPlan(next);
  },{stage,title:stage==='revise'?'正在核对脚本修订计划':stage==='create'?'正在核对脚本创作计划':stage==='prepare'?'正在核对分析素材':stage==='storyboard'?'正在准备分镜任务':stage==='generate'?'正在核对视频生成计划':'正在核对失败任务'});
  const sourceQuery=useQuery({queryKey:[...key,'source',item?.sourceVideoId,item?.productId],
    queryFn:()=>apiClient.videos.getFissionSource(item!.sourceVideoId,item?.productId?[item.productId]:[]),enabled:Boolean(item?.source?.available),retry:false});
  const outputIds=batch?.items.flatMap(i=>i.outputs??[]).map(o=>o.id)??[];
  const materialsQuery=useQuery({queryKey:[...key,'outputs',outputIds],enabled:outputIds.length>0,queryFn:async()=>{
    const materials:VideoMaterial[]=[];
    for(let index=0;index<outputIds.length;index+=10)materials.push(...await Promise.all(outputIds.slice(index,index+10).map(async id=>(await apiClient.videos.getFissionSource(id,[])).material)));
    return materials;
  },retry:false});
  const outputs:VideoMaterial[]=(materialsQuery.data??[]).flatMap(material=>{
    const owner=batch?.items.find(i=>i.outputs?.some(o=>o.id===material.id));
    const task=owner?.outputs?.find(o=>o.id===material.id);
    return owner&&task?[{...material,fissionSourceVideoId:owner.sourceVideoId,fissionSourceIndex:owner.position+1,fissionVariant:task.variant,
      title:'素材'+String(owner.position+1).padStart(2,'0')+'_版本'+String(task.variant).padStart(2,'0')+'_'+material.title}]:[];
  });
  const visibleOutputs=view==='all'?outputs:outputs.filter(v=>item?.outputs?.some(output=>output.id===v.id));
  const boardConfirmed=()=>void perform(async()=>{
    const current=batchRef.current?.items.find(i=>i.id===item?.id);
    if(!batchRef.current||!current)return;
    setConfirmingItemId(current.id);setConfirmationError(null);
    try {
      if(unsavedChild.current)throw new Error('请先保存脚本和商品资料');
      const confirmed=await fissionBatchApi.confirmStoryboard(batchRef.current.id,current);
      await queryClient.cancelQueries({queryKey:[...key,'batch',confirmed.id],exact:true});
      update(confirmed);
      if(!confirmed.items.find(i=>i.id===current.id)?.storyboardConfirmed)throw new Error('服务端尚未确认该分镜，请重新读取状态后重试');
      setSaveState('已保存 · 已确认');
      notify('该条分镜已确认');
    } catch(error) {
      setConfirmationError({itemId:current.id,message:error instanceof Error?error.message:'分镜确认失败，请重试'});
      throw error;
    } finally {setConfirmingItemId(null);}
  },{title:'正在审核并确认分镜'});
  const setCount=(count:number,targetIds:string[])=>void perform(async()=>{
    if(unsavedChild.current)throw new Error(`请先保存当前${recreationMode?'复刻资料':'商品资料'}或口播修改`);
    if(!Number.isSafeInteger(count)||count<1||count>100)throw new Error('每条版数须为1至100的整数');
    for(const id of targetIds){const current=batchRef.current?.items.find(i=>i.id===id);if(current&&batchRef.current&&current.count!==count)update(await fissionBatchApi.save(batchRef.current.id,current,undefined,count));}
  });
  const control=(action:'pause'|'resume'|'stop'|'retry')=>void perform(async()=>{if(batchRef.current)update(await fissionBatchApi.control(batchRef.current.id,action,action==='retry'?selectionIds:undefined));});
  const materialRoute=recreationMode?'/recreation/video-materials':'/video-materials';
  if(!ids.length&&!routeBatchId)return <section className="state-page"><h2>尚未选择短视频素材</h2><CreationHistoryEntry/><button className="btn outline" onClick={()=>navigate(materialRoute)}>新建创作并选择素材</button></section>;
  const loadError=routeBatchId?batchQuery.error:restored.error;
  if(!batch)return <section className="state-page" role={loadError?'alert':undefined}>{loadError?loadError.message:<OperationProgress title={routeBatchId?'正在加载创作记录…':'正在创建裂变批次…'} />}{loadError&&<div className="inline-actions"><button className="btn outline" onClick={()=>void(routeBatchId?batchQuery.refetch():restored.refetch())}>重试</button><button className="btn outline" onClick={()=>navigate('/creation-history')}>返回创作记录</button><button className="btn primary" onClick={()=>navigate(materialRoute)}>重新选择素材</button></div>}</section>;
  // The canonical route remounts the editor; do not expose a disposable draft.
  if(location.pathname!==canonicalPath)return <section className="state-page"><OperationProgress title="正在打开创作记录…" /></section>;
  const currentBusy=Boolean(item?.tasks.some(t=>['running','queued'].includes(t.status)));
  const tasks=batch.items.flatMap(i=>i.tasks);
  const queued=tasks.filter(t=>t.status==='queued').length,running=tasks.filter(t=>t.status==='running').length;
  const failed=tasks.filter(t=>t.status==='failed').length;
  const retryable=(task:FissionBatchItem['tasks'][number])=>task.status==='failed'||(task.status==='cancelled'&&task.errorCode==='REFERENCE_DEPENDENCY_FAILED');
  const hasRetryable=tasks.some(retryable);
  const selectedRetryable=batch.items.some(i=>selectionIds.includes(i.id)&&i.tasks.some(retryable));
  const focusedPosition=batch.items.findIndex(i=>i.id===item?.id);
  return <div className="fission-batch-workspace">
    <header className="batch-heading"><div><h2>{batch.title||'批量裂变工作台'}</h2><div className="batch-totals"><span>参考素材 <b>{batch.items.length}</b></span><span>计划成片 <b>{batch.planned}</b></span><span>已完成 <b>{batch.completed}</b></span><span>失败 <b>{batch.items.filter(i=>i.state==='failed').length}</b></span></div></div>
      <div className="inline-actions"><button className="btn outline" disabled={busy} onClick={restart}><Plus size={16}/>重新开始</button><button className="btn outline" onClick={()=>void perform(async()=>{if(unsavedChild.current)throw new Error('当前有未保存修改，请先保存');navigate('/creation-history');})}><History size={16}/>创作记录</button><button className="btn outline" onClick={()=>void perform(async()=>{if(unsavedChild.current)throw new Error(`请先保存${recreationMode?'复刻资料':'商品资料'}或口播修改`);onChangeSource?.(batch);navigate(materialRoute);})}>更换素材</button></div></header>
    {batch.archivedAt&&<p role="status">当前创作已归档，已有任务和成果保留，可在创作记录中取消归档。</p>}
    <section className="batch-sources" aria-label="批次素材">
      <div className="batch-selection"><label><input type="checkbox" checked={selectionIds.length===batch.items.length} onChange={e=>setSelected(e.target.checked?batch.items.map(i=>i.id):[])} />全选</label>
        <label>统一版数<input type="number" min={1} max={100} value={uniformCount} onChange={e=>setUniformCount(Number(e.target.value))} /></label><button className="btn outline small" disabled={busy||!selectionIds.length} onClick={()=>setCount(uniformCount,selectionIds)}>应用到所选</button>
        <div className="batch-actions" ref={batchActionsRef} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))setBatchActionsOpen(false);}}>
          <button ref={batchActionsButtonRef} className="btn outline small" aria-expanded={batchActionsOpen} aria-controls={batchActionsId} onClick={()=>setBatchActionsOpen(open=>!open)}><Layers size={16}/>批量操作<ChevronDown size={14}/></button>
          {batchActionsOpen&&<div id={batchActionsId} className="batch-actions-panel" role="group" aria-label="所选素材批量操作">
            <span className="batch-actions-selection">已选 {selectionIds.length} 条素材</span>
            <button className="btn outline" disabled={busy||batch.paused||batch.stopped||!selectionIds.length} onClick={()=>prepare('create')}><Layers size={16}/>生成所选仿写脚本</button>
            <button className="btn outline" disabled={busy||batch.paused||batch.stopped||!selectionIds.length} onClick={()=>prepare('generate')}><Play size={16}/>确认批量生成</button>
          </div>}
        </div></div>
      <div className="batch-source-list">{batch.items.map(i=><article key={i.id} className={'batch-source-item'+(i.id===item?.id?' active':'')}>
        <input type="checkbox" aria-label={'选择素材'+(i.position+1)} checked={selectionIds.includes(i.id)} onChange={e=>setSelected(e.target.checked?[...selectionIds,i.id]:selectionIds.filter(id=>id!==i.id))} />
        <button className="batch-source-open" onClick={()=>selectItem(i.id)} disabled={busy} aria-current={i.id===item?.id?'true':undefined}>
          <span className="batch-source-number">{i.position+1}</span>{Boolean(i.source?.metadata?.coverAssetId)&&<img className="batch-source-cover" loading="lazy" src={apiBaseUrl+'/api/v1/video-materials/'+i.sourceVideoId+'/cover'} alt="" onError={e=>{e.currentTarget.hidden=true;}}/>}<span><strong>{i.source?.title||'素材不可读取'}</strong><small>{recreationMode?'复刻参考视频':i.source?.productName||'未关联商品'}</small></span></button>
        <span className={'batch-state '+i.state}>{labels[i.state]??i.state}</span><span className="batch-count">{i.completed}/{i.count} 版</span>
      </article>)}</div>
      <label className="batch-mobile-source">当前素材<select value={item?.id} onChange={e=>selectItem(e.target.value)}>{batch.items.map(i=><option value={i.id} key={i.id}>{i.position+1}. {i.source?.title} · {labels[i.state]}</option>)}</select></label>
      {item&&<label className="batch-mobile-include"><input type="checkbox" checked={selectionIds.includes(item.id)} onChange={e=>setSelected(e.target.checked?[...selectionIds,item.id]:selectionIds.filter(id=>id!==item.id))}/>将当前素材纳入批量操作</label>}
    </section>
    <OperationProgress active={Boolean(operation)&&!plan} title={operation?.title??''} />
    <OperationProgress active={!busy&&['保存中','待保存'].includes(saveState)} title="正在保存裂变配置" />
    {draftSaveError&&<div className="form-error" role="alert">{draftSaveError}<button type="button" className="btn outline small" onClick={()=>{setDraftSaveError('');void flush().catch(cause=>notify(storyboardSaveError(cause)));}}>重试保存配置</button></div>}
    {(error||batchQuery.isError)&&<div className="form-error" role="alert">{error||(<>任务状态同步失败，当前显示最后一次读取的进度。{batchQuery.error?.message}</>)}<button className="btn outline small" onClick={()=>void perform(async()=>{await batchQuery.refetch();})}>重新读取</button></div>}
    <div className="batch-current"><div className="batch-current-nav"><button className="icon-btn" title="上一条素材" aria-label="上一条素材" disabled={focusedPosition<=0||busy} onClick={()=>selectItem(batch.items[focusedPosition-1].id)}><ChevronLeft size={18}/></button><strong>当前素材 {focusedPosition+1}/{batch.items.length}</strong><button className="icon-btn" title="下一条素材" aria-label="下一条素材" disabled={focusedPosition>=batch.items.length-1||busy} onClick={()=>selectItem(batch.items[focusedPosition+1].id)}><ChevronRight size={18}/></button><span role="status">{saveState}</span></div>
    </div>
    {item&&<FissionCreativeWorkspace key={item.id} item={item} paused={batch.paused} progressStale={batchQuery.isError} recreationSessionId={recreationSessionId} productBriefPath={recreationSessionId?undefined:'fission-batches/'+batch.id+'/items/'+item.id+'/product-brief'} material={sourceQuery.data?.material}
      sourceLoading={sourceQuery.isPending&&Boolean(item.source?.available)} sourceError={item.source?.available?sourceQuery.error?.message??'':item.readiness||'原视频文件缺失，请返回素材页补充文件'}
      busy={currentBusy||busy||batch.paused||batch.stopped} onDraftChange={draftChanged} onSaveStoryboard={saveStoryboard} onDirtyChange={dirty=>{unsavedChild.current=dirty;}}
      confirming={confirmingItemId===item.id} confirmationError={confirmationError?.itemId===item.id?confirmationError.message:''}
      onCountChange={count=>setCount(count,[item.id])} onProductSaved={async()=>{
        await queryClient.cancelQueries({queryKey:[...key,'batch',batch.id],exact:true});
        const refreshed=await batchQuery.refetch();
        if(refreshed.error||!refreshed.data)throw refreshed.error??new Error('商品资料已保存，批次状态尚未同步，请重新读取后继续');
        update(refreshed.data);
      }} onConfirm={boardConfirmed}
      onCreate={()=>prepare('create',[item.id])} onRetry={()=>prepare('retry',[item.id])} onGenerate={()=>prepare('generate',[item.id])} notify={notify}/>}
    {(tasks.length>0||batch.paused||batch.stopped)&&<section className="batch-progress" aria-label="任务进度">
      <h3>任务进度</h3>
      <div className="batch-progress-counts"><span>排队中 <b>{queued}</b></span><span>执行中 <b>{running}</b></span><span>已成功 <b>{tasks.filter(t=>t.status==='succeeded').length}</b></span><span>失败 <b>{failed}</b></span></div>
      {item?.tasks.some(t=>t.contentRejection)&&<ul aria-label="上游内容拒绝原因">{item.tasks.filter(t=>t.contentRejection).map(t=><li key={t.id}>{t.variant>0?'第 '+t.variant+' 版：':''}{t.contentRejection!.reason}</li>)}</ul>}
      {batch.paused&&<p role="status">已暂停后续派发，已提交的任务仍会继续。</p>}{batch.stopped&&<p role="status">批次已停止派发，已提交的任务和结果保留。</p>}
      {!batch.stopped&&(queued+running>0||batch.paused||hasRetryable)&&<div className="batch-toolbar" role="group" aria-label="批次任务控制">
        {(queued+running>0||batch.paused)&&<>
          <button className="btn outline" disabled={busy} onClick={()=>control(batch.paused?'resume':'pause')}>{batch.paused?<Play size={16}/>:<Pause size={16}/ >}{batch.paused?'恢复派发':'暂停后续'}</button>
          <button className="btn outline" disabled={busy} onClick={()=>{if(window.confirm('停止尚未启动的任务？已提交的生成仍会继续并保留结果。'))control('stop');}}><Square size={15}/>停止后续</button>
        </>}
        {item?.tasks.some(t=>t.contentRejection)&&<button className="btn outline" disabled={busy||batch.paused||queued+running>0} onClick={()=>prepare('revise',[item.id])}><RotateCcw size={16}/>根据拒绝原因重新生成脚本</button>}
        {hasRetryable&&<button className="btn outline" disabled={busy||batch.paused||!selectedRetryable} onClick={()=>prepare('retry')}><RotateCcw size={16}/>重试所选失败项</button>}
      </div>}
    </section>}
    <div className="batch-result-tabs" role="tablist" aria-label="成片范围"><button role="tab" aria-selected={view==='current'} onClick={()=>setView('current')}>当前素材结果</button><button role="tab" aria-selected={view==='all'} onClick={()=>setView('all')}>全部成片 ({outputs.length})</button></div>
    {materialsQuery.isError&&<div className="form-error" role="alert">成片读取失败：{materialsQuery.error.message}<button className="btn outline small" onClick={()=>void materialsQuery.refetch()}>重新读取成片</button></div>}
    <FissionResults results={[]} serverMode generatedMaterials={visibleOutputs} onNotify={notify} onPush={()=>undefined} onExportJson={()=>{const blob=new Blob([JSON.stringify(visibleOutputs,null,2)],{type:'application/json'});saveExport(blob,'批次素材.json');}} />
    {(view==='all'?batch.items:item?[item]:[]).map(entry=><FissionPartialClips key={entry.id} item={entry} scope={archiveScope} disabled={busy||batch.paused} onRetry={()=>prepare('retry',[entry.id])}/>)}
    <CreationAttemptHistory key={batch.id} batchId={batch.id}/>
    {plan&&<div className="batch-modal-backdrop"><section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="batch-plan-title" className="batch-plan-dialog"><h3 id="batch-plan-title">{plan.stage==='revise'?'确认按拒绝原因修订脚本':plan.stage==='create'?'确认仿写脚本创作':plan.stage==='retry'?'确认恢复失败任务':plan.stage==='generate'?'确认批量视频生成':plan.stage==='storyboard'?'确认分镜生成':'确认素材分析'}</h3>
      {planNotice&&<p role="note">{planNotice}</p>}
      {plan.stage==='revise'&&<p role="note">将结合上游内容拒绝原因与原稿创作新版本。原稿及已生成片段保留，新稿需重新确认，不会自动提交视频生成。</p>}
      {plan.stage==='retry'?<p>是否继续恢复失败任务？</p>:<>
      {plan.specs.some(s=>s.body?.parameters?.mediaTimingPolicyVersion===2)&&<p>媒体时长策略 v2：保留完整音画，小幅偏差自动适配；超出范围保留片段待核对。请求秒数与报价不变。</p>}
      {plan.specs.some(s=>s.body?.parameters?.storyboardRepairSource)&&<p role="note">本次重新规划不兼容的生成片段，保留原口播、字幕、卖点与全片视觉设定。原稿保留，新稿需重新确认。</p>}
      {plan.specs.some(s=>s.body?.parameters?.videoGenerationPlan)&&<ul aria-label="实际视频生成请求">{plan.specs.flatMap((spec,specIndex)=>{
        const execution=spec.body?.parameters?.videoGenerationPlan;
        if(!execution)return [];
        const position=(batch.items.find(i=>i.id===spec.itemId)?.position??0)+1;
        return [<GenerationRequestSummary key={specIndex} position={position} variant={spec.variant} execution={execution}/>];
      })}</ul>}
      {plan.costBreakdown?.outputReview&&<p role="note">成片内容复核最多 {plan.costBreakdown.outputReview.maxCalls} 次模型调用，由企业 API Key 结算，金额以服务商账单为准。未通过的候选不交付，不自动付费重生成视频。</p>}
      <ul>{[...new Set(plan.specs.map(s=>s.itemId))].map(id=><li key={id}>素材 {(batch.items.find(i=>i.id===id)?.position??0)+1}：{plan.stage==='generate'?plan.specs.filter(s=>s.itemId===id).length+' 版':batch.items.find(i=>i.id===id)?.source?.title}</li>)}</ul>
      {plan.specs.some(s=>s.body?.parameters?.recreationOptions)&&<ul aria-label="本次计划的生成设置">{[...new Set(plan.specs.map(s=>s.itemId))].map(id=>{
        const spec=plan.specs.find(s=>s.itemId===id&&s.body?.parameters?.recreationOptions)??plan.specs.find(s=>s.itemId===id);
        const parameters=spec?.body?.parameters,options=parameters?.recreationOptions;
        const legacyDuration=parameters?.durationSeconds??plan.durationSeconds,legacySize=parameters?.size??plan.size;
        return <li key={id}>素材 {(batch.items.find(i=>i.id===id)?.position??0)+1}：{options?recreationOptionsSummary(options):legacyDuration+' 秒 · '+(legacySize==='1280x720'?'横屏 16:9':legacySize==='720x1280'?'竖屏 9:16':legacySize||'原设置')}</li>;
      })}</ul>}
      {recreationMode&&plan.specs.some(s=>s.body?.parameters?.recreationPolicy)&&<ul aria-label="本次计划的版本策略">{plan.specs.flatMap(s=>{
        const strategies=s.body?.parameters?.recreationPolicy?.variants??[];
        const position=(batch.items.find(i=>i.id===s.itemId)?.position??0)+1;
        return strategies.flatMap((strategy,index)=>s.variant>0&&s.variant!==index+1?[]:
          [<li key={s.itemId+'-'+s.stage+'-'+index}>素材 {position} · 第 {index+1} 版：{recreationStrategyLabels[strategy]}</li>]);
      })}</ul>}
      {plan.skipped.length>0&&<div className="batch-plan-skipped"><strong>未纳入本次</strong>{plan.skipped.map(s=><p key={s.itemId}>素材 {(batch.items.find(i=>i.id===s.itemId)?.position??0)+1}：{s.reason}</p>)}</div>}
      </>}
      {error&&<p className="form-error" role="alert">{error}</p>}
      <OperationProgress active={busy} title="正在提交并启动批次任务" />
      <footer><button ref={cancelRef} className="btn outline" disabled={busy} onClick={()=>setPlan(null)}>取消</button><button className="btn primary" disabled={busy||!plan.specs.length} onClick={()=>void perform(async()=>{update(await fissionBatchApi.commit(batch.id,plan.operationId));setPlan(null);notify('已确认并加入批次队列');})}><Check size={16}/>{busy?'提交中…':'确认并开始'}</button></footer>
    </section></div>}
  </div>;
}
import { recreationOptionsSummary } from './recreation-options';
import { GenerationRequestSummary } from './GenerationRequestSummary';
