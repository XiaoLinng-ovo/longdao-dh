import { useEffect,useRef,useState } from 'react';
import { ChevronLeft,ChevronRight,Eye,RefreshCw,X } from 'lucide-react';
import { captureRequestIdentity } from '../../services/request-identity';
import { outputCandidateDiagnosticsApi,type OutputCandidatePage } from '../../services/output-candidate-diagnostics-api';
import { useResourceScope } from '../resource-center/useSavedResourceAssets';
import './reference-quality-settings.css';

const labels:Record<string,string>={'not-assessed':'未评估',qualified:'合格','qualified-with-warnings':'合格（有警告）',insufficient:'未达标'};
export function OutputCandidateDiagnostics(){const scope=useResourceScope();return <Candidates key={scope}/>;}
function Candidates(){
  const [page,setPage]=useState(1),[days,setDays]=useState(30),[data,setData]=useState<OutputCandidatePage|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[preview,setPreview]=useState<{url:string;variant:number}|null>(null);
  const identity=useRef<ReturnType<typeof captureRequestIdentity>|null>(null),sequence=useRef(0),previewSequence=useRef(0),url=useRef('');
  const close=()=>{previewSequence.current++;if(url.current)URL.revokeObjectURL(url.current);url.current='';setPreview(null);};
  useEffect(()=>{void load();return()=>{sequence.current++;previewSequence.current++;if(url.current)URL.revokeObjectURL(url.current);url.current='';};},[page,days]);
  async function load(){
    close();const ticket=++sequence.current;setBusy(true);setError('');setData(null);
    try{if(!identity.current)identity.current=captureRequestIdentity();identity.current.assertCurrent();const result=await outputCandidateDiagnosticsApi.list(page,days,identity.current.identity??undefined);identity.current.assertCurrent();if(ticket===sequence.current)setData(result);}
    catch(cause){if(ticket===sequence.current)setError(cause instanceof Error?cause.message:'候选读取失败');}finally{if(ticket===sequence.current)setBusy(false);}
  }
  async function view(id:string,variant:number){
    close();const ticket=++previewSequence.current;setBusy(true);setError('');
    try{identity.current!.assertCurrent();const blob=await outputCandidateDiagnosticsApi.preview(id,identity.current!.identity??undefined);identity.current!.assertCurrent();
      if(ticket!==previewSequence.current)return;url.current=URL.createObjectURL(blob);setPreview({url:url.current,variant});}
    catch(cause){if(ticket===previewSequence.current)setError(cause instanceof Error?cause.message:'候选预览失败');}finally{if(ticket===previewSequence.current)setBusy(false);}
  }
  return <section className="card" aria-label="私有成片候选"><div className="card-header"><h3>私有成片候选</h3><div className="quality-diagnostic-controls"><label>创建时间<select aria-label="候选创建时间" disabled={busy} value={days} onChange={event=>{setPage(1);setDays(Number(event.target.value));}}><option value={7}>近7天</option><option value={30}>近30天</option><option value={90}>近90天</option></select></label><button type="button" className="btn outline small" title="刷新候选" aria-label="刷新候选" disabled={busy} onClick={()=>void load()}><RefreshCw size={16}/></button></div></div><div className="card-body">
    {error&&<p role="alert">{error}</p>}{busy&&<p role="status">正在读取候选</p>}
    {data&&<><div className="quality-diagnostic-table"><table><thead><tr><th>创建时间</th><th>版本</th><th>结论</th><th>交付</th><th>预览</th></tr></thead><tbody>{data.items.map(item=><tr key={item.id}><td><time dateTime={item.createdAt}><span>{new Date(item.createdAt).toLocaleDateString('zh-CN')}</span><span>{new Date(item.createdAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</span></time></td><td>{item.variantIndex}</td><td>{labels[item.decision]??item.decision}</td><td>{item.published?'已交付':'未交付'}</td><td><button type="button" className="btn outline small" title={'预览候选第'+item.variantIndex+'版'} aria-label={'预览候选第'+item.variantIndex+'版'} disabled={busy||!item.canPreview} onClick={()=>void view(item.id,item.variantIndex)}><Eye size={16}/></button></td></tr>)}</tbody></table></div>{!data.items.length&&<p>暂无候选</p>}<div className="quality-diagnostic-controls"><button type="button" className="btn outline small" title="上一页候选" aria-label="上一页候选" disabled={busy||!data.pageInfo.hasPreviousPage} onClick={()=>setPage(value=>value-1)}><ChevronLeft size={16}/></button><span>{page} / {Math.max(1,Math.ceil(data.total/10))}</span><button type="button" className="btn outline small" title="下一页候选" aria-label="下一页候选" disabled={busy||!data.pageInfo.hasNextPage} onClick={()=>setPage(value=>value+1)}><ChevronRight size={16}/></button></div></>}
    {preview&&<div className="quality-candidate-preview"><div className="quality-diagnostic-controls"><h4>私有候选 第{preview.variant}版</h4><button type="button" className="btn outline small" title="关闭候选预览" aria-label="关闭候选预览" onClick={close}><X size={16}/></button></div><video src={preview.url} controls controlsList="nodownload" preload="metadata" aria-label="私有候选视频"/></div>}
  </div></section>;
}
