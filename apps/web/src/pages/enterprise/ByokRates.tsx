import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Save } from 'lucide-react';
import { enterpriseRequest as request } from '../../services/enterprise-api';
const services={'frame-analysis':'参考视频分析','storyboard':'脚本 / 分镜','video-original':'原创视频 / 每 5 秒','video-remix':'剪辑视频 / 每版'};
export function ByokRates(){
  const rates=useQuery({queryKey:['platform-byok-rates'],queryFn:()=>request<{items:Array<{service:string;name:string;credits:number;version:number}>}>('platform/service-rates')});
  const [service,setService]=useState('frame-analysis'),[credits,setCredits]=useState(1),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  return <><section className="enterprise-section"><form className="enterprise-form" onSubmit={e=>{e.preventDefault();if(busy)return;setBusy(true);setMessage('');void request('platform/service-rates',{service,name:services[service as keyof typeof services],credits},'PUT').then(()=>rates.refetch()).then(()=>setMessage('已保存')).catch(error=>setMessage(error.message)).finally(()=>setBusy(false));}}>
    <label>平台服务<select value={service} onChange={e=>setService(e.target.value)}>{Object.entries(services).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    <label>平台服务算力点<input type="number" min={1} max={1000000} required value={credits} onChange={e=>setCredits(Number(e.target.value))}/></label>
    <div className="enterprise-actions wide"><button className="btn primary" disabled={busy}><Save/>保存服务费</button></div></form></section>
    {message&&<p role="status">{message}</p>}{rates.error&&<p role="alert">{rates.error.message}</p>}
    <div className="enterprise-table"><table><thead><tr><th>服务</th><th>平台服务点数</th><th>上游模型点数</th><th>版本</th></tr></thead><tbody>{rates.data?.items.map(row=><tr key={row.service}><td>{row.name}</td><td>{row.credits}</td><td>0</td><td>v{row.version}</td></tr>)}</tbody></table></div></>;
}
