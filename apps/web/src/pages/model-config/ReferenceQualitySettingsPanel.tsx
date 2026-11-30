import { useEffect,useRef,useState } from 'react';
import { RefreshCw,Save } from 'lucide-react';
import { referenceQualitySettingsApi,type ReferenceQualitySettings,type QualityRollout } from '../../services/reference-quality-settings-api';
import { captureRequestIdentity } from '../../services/request-identity';
import { useResourceScope } from '../resource-center/useSavedResourceAssets';
import './reference-quality-settings.css';
import { QualityDiagnosticsPanel } from './QualityDiagnosticsPanel';
import { OutputCandidateDiagnostics } from './OutputCandidateDiagnostics';
import { NativeVideoDiagnosticsPanel } from './NativeVideoDiagnosticsPanel';

export function ReferenceQualitySettingsPanel(){const scope=useResourceScope();return <QualitySettingsEditor key={scope}/>;}
function QualitySettingsEditor(){
  const [settings,setSettings]=useState<ReferenceQualitySettings|null>(null),[draft,setDraft]=useState<QualityRollout|null>(null),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const identity=useRef<ReturnType<typeof captureRequestIdentity>|null>(null),alive=useRef(false),inflight=useRef(false);
  useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;};},[]);
  async function load(){
    setLoading(true);setError('');setMessage('');
    try{if(!identity.current)identity.current=captureRequestIdentity();identity.current.assertCurrent();const value=await referenceQualitySettingsApi.get(identity.current.identity??undefined);identity.current.assertCurrent();if(alive.current){setSettings(value);setDraft(value.rollout);}}
    catch(cause){if(alive.current)setError(cause instanceof Error?cause.message:'质量策略读取失败');}
    finally{if(alive.current)setLoading(false);}
  }
  async function save(){
    if(!draft||!settings?.canEdit||inflight.current)return;
    if(!Number.isInteger(draft.percentage)||draft.percentage<0||draft.percentage>100){setError('灰度比例须为0至100的整数');return;}
    inflight.current=true;setSaving(true);setError('');setMessage('');
    try{identity.current?.assertCurrent();const rollout=await referenceQualitySettingsApi.save(draft,identity.current?.identity??undefined);identity.current?.assertCurrent();if(alive.current){setSettings({...settings,rollout});setDraft(rollout);setMessage('当前企业质量策略已保存');}}
    catch(cause){if(alive.current)setError(cause instanceof Error?cause.message:'质量策略保存失败');}
    finally{inflight.current=false;if(alive.current)setSaving(false);}
  }
  const dirty=Boolean(settings&&draft&&(settings.rollout.enabled!==draft.enabled||settings.rollout.percentage!==draft.percentage));
  return <><section className="card" aria-label="视频裂变质量灰度"><div className="card-header"><h3>视频裂变质量灰度</h3><button type="button" className="btn outline small" title="刷新质量策略" aria-label="刷新质量策略" disabled={loading||saving} onClick={()=>void load()}><RefreshCw size={16}/></button></div><div className="card-body">
    {loading&&<p role="status">正在读取当前企业质量策略</p>}
    {settings&&draft&&<><dl className="quality-policy-limits"><dt>参考素材上限</dt><dd>{settings.limits.referenceMaxSeconds}秒 / {Math.round(settings.limits.sourceMaxBytes/1024/1024)}MiB</dd><dt>成片时长上限</dt><dd>{settings.limits.outputTargetMaxSeconds}秒</dd><dt>自动视频重生成</dt><dd>{settings.limits.automaticVideoRegenerations}次</dd><dt>配置版本</dt><dd>{settings.rollout.revision}</dd></dl>
      <fieldset disabled={!settings.canEdit||loading||saving}><label className="quality-rollout-toggle"><input type="checkbox" checked={draft.enabled} onChange={e=>setDraft({...draft,enabled:e.target.checked})}/>当前企业启用新质量链路</label>
      <label>新任务灰度比例（%）<input type="number" min={0} max={100} step={1} value={draft.percentage} onChange={e=>setDraft({...draft,percentage:Number(e.target.value)})}/></label>
      {settings.canEdit&&<button type="button" className="btn primary" disabled={!dirty} onClick={()=>void save()}><Save size={16}/>{saving?'保存中':'保存质量策略'}</button>}</fieldset></>}
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
  </div></section>{settings?.canEdit&&<><NativeVideoDiagnosticsPanel/><QualityDiagnosticsPanel/><OutputCandidateDiagnostics/></>}</>;
}
