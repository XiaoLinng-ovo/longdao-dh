import {useEffect,useRef,useState} from 'react';
import {Check,RefreshCw,X,Play} from 'lucide-react';
import {nativeSpeechReviewApi,type NativeSpeechReview} from '../../services/native-speech-review-api';
import './native-speech-review.css';

export function NativeSpeechReviewDialog({taskId,onClose,onResume}:{taskId:string;onClose:()=>void;onResume:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null),controller=useRef<AbortController|null>(null),lock=useRef(false);
  const [review,setReview]=useState<NativeSpeechReview|null>(null),[selected,setSelected]=useState('');
  const [heard,setHeard]=useState(false),[confirmed,setConfirmed]=useState(false),[note,setNote]=useState('');
  const [busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[saved,setSaved]=useState(false);
  const shot=review?.shots.find(item=>item.assetId===selected);
  useEffect(()=>{
    const abort=new AbortController();controller.current=abort;
    const node=dialog.current!,previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;
    node.showModal();document.body.style.overflow='hidden';
    void nativeSpeechReviewApi.get(taskId,abort.signal).then(result=>{
      if(abort.signal.aborted)return;
      setReview(result);setSaved(result.shots.some(item=>Boolean(item.approval)));
      setSelected((result.shots.find(item=>item.canApprove&&!item.approval)??result.shots[0])?.assetId??'');
    }).catch(cause=>{if(!abort.signal.aborted)setError(cause instanceof Error?cause.message:'原声复核加载失败');})
      .finally(()=>{if(!abort.signal.aborted)setLoading(false);});
    return()=>{abort.abort();node.close();document.body.style.overflow=overflow;previous?.focus();};
  },[taskId]);
  useEffect(()=>{setHeard(false);setConfirmed(false);setNote('');},[selected,shot?.receiptKey]);

  async function save(action:'approve'|'recheck') {
    if(!shot||lock.current)return;
    lock.current=true;setBusy(true);setError('');setSaved(false);
    try {
      await nativeSpeechReviewApi.save(taskId,{assetId:shot.assetId,receiptKey:shot.receiptKey,action,...(action==='approve'?{listened:heard&&confirmed,note:note.trim()}:{})},controller.current?.signal);
      if(controller.current?.signal.aborted)return;
      setSaved(true);
      const result=await nativeSpeechReviewApi.get(taskId,controller.current?.signal);
      if(!controller.current?.signal.aborted)setReview(result);
    }catch(cause){if(!controller.current?.signal.aborted)setError(cause instanceof Error?cause.message:'保存复核失败');}
    finally{lock.current=false;if(!controller.current?.signal.aborted)setBusy(false);}
  }

  return <dialog ref={dialog} className="native-review-dialog" aria-labelledby="native-review-title" onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <header><h2 id="native-review-title">原声核听</h2><button type="button" className="btn outline icon" aria-label="关闭原声核听" disabled={busy} onClick={onClose}><X size={18}/></button></header>
    {loading?<p role="status">正在加载原镜头…</p>:review?.shots.length?<>
      <label className="native-review-select">镜头<select aria-label="复核镜头" value={selected} disabled={busy} onChange={event=>setSelected(event.target.value)}>
        {review.shots.map(item=><option key={item.assetId} value={item.assetId}>第 {item.variant} 版 · 镜头 {item.shot}{item.approval?' · 已核听确认':item.canApprove?' · 待核听':''}</option>)}
      </select></label>
      {shot&&<>
        <video key={shot.assetId+shot.receiptKey} controls playsInline preload="metadata" src={shot.url} aria-label="待核听原镜头" onEnded={()=>setHeard(true)}/>
        <dl><dt>保存的口播</dt><dd>{shot.expected||'暂无检查凭据'}</dd><dt>ASR 识别结果</dt><dd>{shot.actual||'待重新识别'}</dd><dt>复核状态</dt><dd>{shot.approval?'已人工核听确认':shot.verdict==='passed'?'自动校验通过':shot.verdict==='ORIGINAL_NATIVE_RECOGNITION_UNCERTAIN'?'识别证据不足':shot.verdict==='not-checked'?'待识别':'口播存在差异'}</dd></dl>
        {shot.approval&&<p role="status">{shot.approval.note}</p>}
        {shot.canApprove&&!shot.approval&&<div className="native-review-confirm">
          <label><input type="checkbox" checked={confirmed} disabled={!heard||busy} onChange={event=>setConfirmed(event.target.checked)}/>已完整核听，确认实际口播与保存文案一致</label>
          <label>核听结论<textarea aria-label="核听结论" value={note} maxLength={500} rows={2} disabled={busy} onChange={event=>setNote(event.target.value)}/></label>
          <button className="btn primary" type="button" disabled={!heard||!confirmed||note.trim().length<2||busy} onClick={()=>void save('approve')}><Check size={16}/>确认原声</button>
        </div>}
        {review.status==='failed'&&<button className="btn outline" type="button" disabled={busy||!shot.receiptKey} onClick={()=>void save('recheck')}><RefreshCw size={16}/>重新识别此镜头</button>}
      </>}
    </>:<p>暂无可核听的已生成镜头</p>}
    {error&&<p role="alert" className="form-error">{error}</p>}
    {saved&&<p role="status">复核操作已保存</p>}
    <footer><button className="btn outline" type="button" disabled={busy} onClick={onClose}>关闭</button><button className="btn primary" type="button" disabled={loading||busy||Boolean(error)||review?.status!=='failed'} onClick={onResume}><Play size={16}/>恢复任务</button></footer>
  </dialog>;
}
