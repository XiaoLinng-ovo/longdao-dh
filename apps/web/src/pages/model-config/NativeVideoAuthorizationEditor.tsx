import {useEffect,useRef,useState} from 'react';
import {RefreshCw,Save,X} from 'lucide-react';
import {nativeVideoAuthorizationApi,validateNativeVideoAuthorizationSettings,type NativeVideoAuthorizationSettings,type NativeVideoAuthorizationCommand} from '../../services/native-video-authorization-api';
import {captureRequestIdentity} from '../../services/request-identity';
import './reference-quality-settings.css';

const localDate=(value:string)=>{const date=new Date(value);return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);};
export function NativeVideoAuthorizationEditor({onSaved,onClose}:{onSaved:()=>void;onClose:()=>void}){
  const [data,setData]=useState<NativeVideoAuthorizationSettings|null>(null),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(''),[unconfirmed,setUnconfirmed]=useState(false);
  const [enabled,setEnabled]=useState(false),[compatibility,setCompatibility]=useState(''),[outbound,setOutbound]=useState(''),[validUntil,setValidUntil]=useState(''),[acknowledged,setAcknowledged]=useState(false);
  const identity=useRef<ReturnType<typeof captureRequestIdentity>|null>(null),sequence=useRef(0),alive=useRef(false),inflight=useRef(false);
  useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;sequence.current++;};},[]);
  async function load(){
    if(inflight.current)return;
    const ticket=++sequence.current;setLoading(true);setError('');setData(null);setAcknowledged(false);setUnconfirmed(false);
    try{
      identity.current??=captureRequestIdentity();identity.current.assertCurrent();
      const current=identity.current.identity;
      if(!current?.workspaceId)throw new Error('登录账号或工作空间需要重新确认，请刷新页面');
      const value=validateNativeVideoAuthorizationSettings(await nativeVideoAuthorizationApi.get(current),current.workspaceId);identity.current.assertCurrent();
      if(alive.current&&ticket===sequence.current){setData(value);setEnabled(value.authorization?.enabled??false);setCompatibility(value.authorization?.compatibilitySha256??'');setOutbound(value.authorization?.outboundAuthorizationSha256??'');setValidUntil(value.authorization?localDate(value.authorization.validUntil):'');}
    }catch(cause){if(alive.current&&ticket===sequence.current)setError(cause instanceof Error?cause.message:'视频语义授权读取失败');}
    finally{if(alive.current&&ticket===sequence.current)setLoading(false);}
  }
  async function save(){
    if(!data||inflight.current||unconfirmed)return;
    const current=identity.current?.identity;
    if(!current?.workspaceId){setError('登录账号或工作空间需要重新确认，请刷新页面');return;}
    let command:NativeVideoAuthorizationCommand;
    if(enabled){
      if(!data.selection){setError('当前企业视频分析来源不可用');return;}
      if(!acknowledged){setError('尚未确认网关兼容及素材外发授权');return;}
      const compatibilitySha256=compatibility.trim().toLowerCase(),outboundAuthorizationSha256=outbound.trim().toLowerCase(),expiry=Date.parse(validUntil);
      if(![compatibilitySha256,outboundAuthorizationSha256].every(hash=>/^[a-f0-9]{64}$/.test(hash))){setError('证据指纹须为64位SHA-256');return;}
      if(!Number.isFinite(expiry)||expiry<=Date.now()){setError('授权有效期须晚于当前时间');return;}
      const {sourceConfigId,sourceRevision,bindingRevision,enterpriseRevision}=data.selection;
      command={enabled:true,expectedRevision:data.revision,sourceConfigId,sourceRevision,bindingRevision,enterpriseRevision,compatibilitySha256,outboundAuthorizationSha256,validUntil:new Date(expiry).toISOString(),acknowledged:true};
    }else{
      if(!data.authorization?.enabled){setError('当前没有需要停用的授权');return;}
      command={enabled:false,expectedRevision:data.revision};
    }
    inflight.current=true;setSaving(true);setError('');
    try{
      identity.current?.assertCurrent();const result=await nativeVideoAuthorizationApi.save(command,current);identity.current?.assertCurrent();
      if(!result||result.version!==1||result.workspaceId!==current.workspaceId||result.revision!==data.revision+1||result.enabled!==command.enabled)throw new Error('保存结果未确认，请刷新授权状态');
      if(alive.current)onSaved();
    }catch(cause){if(alive.current){setUnconfirmed(true);setError(cause instanceof Error?cause.message:'保存结果未确认，请刷新授权状态');}}
    finally{inflight.current=false;if(alive.current)setSaving(false);}
  }
  const dirty=!!data&&(enabled!==(data.authorization?.enabled??false)||enabled&&(compatibility!==data.authorization?.compatibilitySha256||outbound!==data.authorization?.outboundAuthorizationSha256||validUntil!==(data.authorization?localDate(data.authorization.validUntil):'')
    ||!!data.selection&&['sourceConfigId','sourceRevision','bindingRevision','enterpriseRevision'].some(key=>data.selection?.[key as keyof typeof data.selection]!==data.authorization?.[key as keyof typeof data.authorization])));
  return <section className="native-video-authorization" aria-label="当前工作空间视频语义授权">
    <div className="native-video-diagnostics-header"><h3>视频语义授权</h3><div className="native-video-actions">
      <button type="button" className="btn outline small" title="刷新视频语义授权" aria-label="刷新视频语义授权" disabled={loading||saving} onClick={()=>void load()}><RefreshCw size={16}/></button>
      <button type="button" className="btn outline small" title="关闭视频语义授权" aria-label="关闭视频语义授权" disabled={saving} onClick={onClose}><X size={16}/></button>
    </div></div>
    {loading&&<p role="status">正在读取视频语义授权</p>}
    {data&&<form onSubmit={event=>{event.preventDefault();void save();}}>
      <dl className="quality-policy-limits"><dt>配置版本</dt><dd>{data.revision}</dd><dt>视频分析来源</dt><dd>{data.selection?data.selection.name+' / '+data.selection.model:'当前来源不可用'}</dd>
        {data.selection&&<><dt>模型 / 用途 / 企业修订</dt><dd>{data.selection.sourceRevision} / {data.selection.bindingRevision} / {data.selection.enterpriseRevision}</dd></>}
      </dl>
      <fieldset disabled={loading||saving||unconfirmed}>
        <label className="native-video-toggle"><input type="checkbox" checked={enabled} disabled={!data.selection&&!enabled} onChange={event=>{setEnabled(event.target.checked);setAcknowledged(false);}}/>当前工作空间启用视频语义输入</label>
        <div className="native-video-authorization-fields">
          <label>网关兼容证据 SHA-256<input type="text" spellCheck={false} maxLength={64} value={compatibility} disabled={!enabled||!data.selection} onChange={event=>setCompatibility(event.target.value)}/></label>
          <label>素材外发授权 SHA-256<input type="text" spellCheck={false} maxLength={64} value={outbound} disabled={!enabled||!data.selection} onChange={event=>setOutbound(event.target.value)}/></label>
          <label>授权有效期（本地时间）<input type="datetime-local" value={validUntil} disabled={!enabled||!data.selection} onChange={event=>setValidUntil(event.target.value)}/></label>
        </div>
        <label className="native-video-toggle"><input type="checkbox" checked={acknowledged} disabled={!enabled||!data.selection} onChange={event=>setAcknowledged(event.target.checked)}/>网关兼容及本工作空间素材外发授权已核对</label>
        <button type="submit" className="btn primary" disabled={!dirty||enabled&&(!data.selection||!acknowledged)}><Save size={16}/>{saving?'保存中':'保存视频语义授权'}</button>
      </fieldset>
    </form>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
