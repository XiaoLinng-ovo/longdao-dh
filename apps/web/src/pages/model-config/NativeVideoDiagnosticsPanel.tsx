import { useEffect,useRef,useState } from 'react';
import { RefreshCw,Settings2 } from 'lucide-react';
import {NativeVideoAuthorizationEditor} from './NativeVideoAuthorizationEditor';
import { referenceQualitySettingsApi,type NativeVideoDiagnostics,type NativeVideoStatus } from '../../services/reference-quality-settings-api';
import { captureRequestIdentity } from '../../services/request-identity';
import { useResourceScope } from '../resource-center/useSavedResourceAssets';
import './reference-quality-settings.css';

const statuses:Record<NativeVideoStatus,string>={
  'not-configured':'未配置','disabled':'已停用','organization-inactive':'企业非活动状态','expired':'授权已过期',
  'enterprise-disabled':'企业 AI 已停用','source-unavailable':'模型来源不可用','source-changed':'模型来源版本已变化',
  'enterprise-changed':'企业配置版本已变化','binding-changed':'用途绑定已变化','ready':'授权有效（未验真）',
};
export function NativeVideoDiagnosticsPanel(){
  const scope=useResourceScope();
  return <NativeVideoStatusPanel key={scope}/>;
}
function NativeVideoStatusPanel(){
  const [data,setData]=useState<NativeVideoDiagnostics|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[editing,setEditing]=useState(false),[message,setMessage]=useState('');
  const identity=useRef<ReturnType<typeof captureRequestIdentity>|null>(null),sequence=useRef(0);
  useEffect(()=>{void load();return()=>{sequence.current++;};},[]);
  async function load(){
    const ticket=++sequence.current;setLoading(true);setError('');setData(null);setMessage('');
    try{
      if(!identity.current)identity.current=captureRequestIdentity();
      identity.current.assertCurrent();
      const result=await referenceQualitySettingsApi.nativeVideo(identity.current.identity??undefined);
      identity.current.assertCurrent();
      if(!result||result.version!==1||!Object.hasOwn(statuses,result.status)||result.protocol!=='dashscope-video-url-v1'
        ||typeof result.enabled!=='boolean'||typeof result.evidenceRecorded!=='boolean'||typeof result.workspaceId!=='string'
        ||result.evidenceAuthenticityVerified!==false||result.continuousMotionVerified!==false||result.automaticEnrollment!==false||typeof result.writeAvailable!=='boolean'
        ||!Number.isSafeInteger(result.revision)||result.revision<0||!Number.isFinite(Date.parse(result.generatedAt))
        ||result.validUntil!==null&&!Number.isFinite(Date.parse(result.validUntil))
        ||result.status==='ready'&&(!result.enabled||result.revision<1||!result.evidenceRecorded||result.validUntil===null||Date.parse(result.validUntil)<=Date.parse(result.generatedAt))
        ||result.limits?.proxyFps!==8||result.limits.sampleFps!==2||result.limits.maxClipSeconds!==60||result.limits.maxClipBytes!==8388608
        ||identity.current.identity?.workspaceId&&result.workspaceId!==identity.current.identity.workspaceId)
        throw new Error('视频语义诊断版本或作用域不匹配，请刷新后重试');
      if(ticket===sequence.current)setData(result);
    }catch(cause){if(ticket===sequence.current)setError(cause instanceof Error?cause.message:'视频语义诊断读取失败');}
    finally{if(ticket===sequence.current)setLoading(false);}
  }
  return <section className="native-video-diagnostics" aria-label="当前工作空间视频语义诊断">
    <div className="native-video-diagnostics-header"><h3>当前工作空间视频语义诊断</h3><div className="native-video-actions"><button type="button" className="btn outline small" aria-label="刷新视频语义诊断" title="刷新视频语义诊断" disabled={loading||editing} onClick={()=>void load()}><RefreshCw size={16}/></button>
      {data?.writeAvailable&&<button type="button" className="btn outline small" aria-label="管理视频语义授权" title="管理视频语义授权" disabled={loading||editing} onClick={()=>setEditing(true)}><Settings2 size={16}/></button>}
    </div></div>
    {loading&&<p role="status">正在读取视频语义诊断</p>}{error&&<p role="alert">{error}</p>}
    {data&&<dl className="quality-policy-limits">
      <dt>授权状态</dt><dd>{statuses[data.status]}</dd><dt>配置版本</dt><dd>{data.revision}</dd>
      <dt>授权有效期</dt><dd>{data.validUntil?new Date(data.validUntil).toLocaleString('zh-CN'):'未登记'}</dd>
      <dt>证据声明</dt><dd>{data.evidenceRecorded?'已登记':'未登记'}</dd><dt>声明真实性</dt><dd>未验真</dd>
      <dt>连续动作质量</dt><dd>未验证</dd><dt>单窗口上限</dt><dd>{data.limits.maxClipSeconds}秒 / {data.limits.maxClipBytes/1024/1024}MiB</dd>
      <dt>代理帧率</dt><dd>{data.limits.proxyFps}帧/秒</dd><dt>模型采样帧率</dt><dd>{data.limits.sampleFps}帧/秒</dd>
      <dt>自动登记</dt><dd>关闭</dd><dt>写入入口</dt><dd>{data.writeAvailable?'受控登记':'未开放'}</dd><dt>诊断时间</dt><dd>{new Date(data.generatedAt).toLocaleString('zh-CN')}</dd>
    </dl>}
    {data&&editing&&<NativeVideoAuthorizationEditor onSaved={()=>{setEditing(false);void load();setMessage('当前工作空间视频语义授权已保存');}} onClose={()=>{setEditing(false);void load();}}/>}
    {message&&<p role="status">{message}</p>}
  </section>;
}
