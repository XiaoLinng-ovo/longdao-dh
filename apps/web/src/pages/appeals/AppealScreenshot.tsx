import {useRef,useState} from 'react';
import {apiBaseUrl} from '../../services/api-config';
export function AppealScreenshot({id,onSaved}:{id:string;onSaved:()=>Promise<void>}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const attempt=useRef<{file:File;key:string}|null>(null),lock=useRef(false);
  async function upload(file:File){
    if(lock.current)return;
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||!file.size||file.size>5*1024*1024){setError('请上传不超过 5 MB 的 PNG、JPEG 或 WebP 截图');return;}
    lock.current=true;setBusy(true);setError('');
    if(attempt.current?.file!==file)attempt.current={file,key:crypto.randomUUID()};
    try{
      const headers=new Headers({'content-type':file.type,'x-upload-attempt-id':attempt.current!.key});
      const csrf=document.cookie.split(';').map(s=>s.trim()).find(s=>s.startsWith('ld_csrf='));if(csrf)headers.set('x-csrf-token',decodeURIComponent(csrf.slice(8)));
      const response=await fetch(apiBaseUrl+'/api/v1/my/appeals/'+id+'/attachments',{method:'POST',credentials:'include',headers,body:file,signal:AbortSignal.timeout(30000)});
      const body=await response.json();if(!response.ok||body.error)throw new Error(body.error?.message??'截图上传失败');
      attempt.current=null;await onSaved();
    }catch(cause){setError(cause instanceof Error?cause.message:'截图上传失败');}finally{lock.current=false;setBusy(false);}
  }
  return <section><h2>补充截图</h2><label>截图（每个工单最多 3 张，单张不超过 5 MB）<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={e=>{const file=e.target.files?.[0];if(file)void upload(file);}}/></label>{busy&&<p role="status">正在上传截图…</p>}{error&&<p role="alert">{error}{attempt.current&&<button type="button" className="btn outline small" disabled={busy} onClick={()=>void upload(attempt.current!.file)}>重试上传</button>}</p>}</section>;
}

