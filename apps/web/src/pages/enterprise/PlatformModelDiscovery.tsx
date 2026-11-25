import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { enterpriseRequest as request, type Capability, type EnterpriseModelProbe } from '../../services/enterprise-api';

export function PlatformModelDiscovery({onSelect}:{onSelect:(model:string,capabilities:Capability[])=>void}) {
  const [key,setKey]=useState(''),[probe,setProbe]=useState<EnterpriseModelProbe|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const models=probe?[...probe.items.map(item=>item.model),...probe.unreviewed,...probe.disabled].sort():[];
  return <section className="enterprise-section">
    <h3>检测服务模型</h3>
    <form className="enterprise-form" onSubmit={event=>{event.preventDefault();if(busy)return;setBusy(true);setError('');setProbe(null);
      void request<EnterpriseModelProbe>('platform/model-catalog/models',{apiKey:key.trim()}).then(value=>{setProbe(value);setKey('');}).catch(cause=>setError(cause instanceof Error?cause.message:'检测失败')).finally(()=>setBusy(false));
    }}>
      <label>检测用 API Key<input type="password" required minLength={8} maxLength={4096} autoComplete="new-password" disabled={busy} value={key} onChange={event=>setKey(event.target.value)}/></label>
      <div className="enterprise-actions"><button className="btn outline" disabled={busy||key.trim().length<8}><RefreshCw/>{busy?'检测中':'检测模型'}</button></div>
      {error&&<p className="enterprise-message wide" role="alert">{error}</p>}
      {probe&&<><p className="enterprise-message wide" role="status">连接成功，共发现 {probe.total} 个模型，{probe.unreviewed.length} 个尚未登记。检测不会保存密钥，也不会自动登记模型。</p>
        <label className="wide">检测到的模型<select value="" disabled={busy||!models.length} onChange={event=>{const model=event.target.value;if(model)onSelect(model,probe.items.find(item=>item.model===model)?.capabilities??[]);}}><option value="">{models.length?'选择待登记或编辑的模型':'当前 Key 无可用模型'}</option>{models.map(model=><option value={model} key={model}>{model}{probe.unreviewed.includes(model)?'（待登记）':probe.disabled.includes(model)?'（已停用）':'（已登记）'}</option>)}</select></label></>}
    </form>
  </section>;
}
