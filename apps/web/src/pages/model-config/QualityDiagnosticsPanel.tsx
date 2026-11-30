import { useEffect,useRef,useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { referenceQualitySettingsApi,type QualityDiagnostics } from '../../services/reference-quality-settings-api';
import { captureRequestIdentity } from '../../services/request-identity';
import { useResourceScope } from '../resource-center/useSavedResourceAssets';
import './reference-quality-settings.css';

const labels:Record<string,string>={queued:'排队中',running:'执行中',succeeded:'成功',failed:'失败',cancelled:'已取消',reference:'原片解析',creative:'创作',compiler:'分镜编译',output:'成片',qualified:'合格','qualified-with-warnings':'合格（有警告）',insufficient:'未达标','not-assessed':'未评估','output-review':'成片复核','reference-review':'文字复核与检索','native-speech':'原声识别复查','reference-model':'画面理解与叙事融合'};
export function QualityDiagnosticsPanel(){const scope=useResourceScope();return <Diagnostics key={scope}/>;}
function Diagnostics(){
  const [days,setDays]=useState(30),[data,setData]=useState<QualityDiagnostics|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
  const identity=useRef<ReturnType<typeof captureRequestIdentity>|null>(null),sequence=useRef(0);
  useEffect(()=>{void load(days);return()=>{sequence.current++;};},[days]);
  async function load(windowDays:number){
    const ticket=++sequence.current;setLoading(true);setError('');setData(null);
    try{if(!identity.current)identity.current=captureRequestIdentity();identity.current.assertCurrent();const result=await referenceQualitySettingsApi.diagnostics(windowDays,identity.current.identity??undefined);identity.current.assertCurrent();if(ticket===sequence.current)setData(result);}
    catch(cause){if(ticket===sequence.current)setError(cause instanceof Error?cause.message:'质量诊断读取失败');}
    finally{if(ticket===sequence.current)setLoading(false);}
  }
  return <section className="card" aria-label="当前企业质量诊断"><div className="card-header"><h3>当前企业质量诊断</h3><div className="quality-diagnostic-controls"><label>任务创建时间<select aria-label="任务创建时间" value={days} disabled={loading} onChange={e=>setDays(Number(e.target.value))}><option value={7}>近7天</option><option value={30}>近30天</option><option value={90}>近90天</option></select></label><button type="button" className="btn outline small" aria-label="刷新质量诊断" title="刷新质量诊断" disabled={loading} onClick={()=>void load(days)}><RefreshCw size={16}/></button></div></div><div className="card-body">
    {loading&&<p role="status">正在读取质量诊断</p>}{error&&<p role="alert">{error}</p>}
    {data&&<><dl className="quality-policy-limits"><dt>新链路任务</dt><dd>{data.cohortTasks}</dd><dt>无质量报告</dt><dd>{data.tasksWithoutReports}</dd><dt>缺费用凭据请求</dt><dd>{data.requestsWithoutCost}</dd><dt>复用凭据</dt><dd>{data.inheritedReceipts}</dd><dt>费用统计范围</dt><dd>{data.costScope==='creative-output-and-reference-model-review-only'?'创作、成片、文字复核/检索及画面理解；非全链路总费用':data.costScope==='creative-output-and-reference-review-only'?'创作、成片及文字复核/检索；非全链路总费用':'创作与成片复核；非全链路总费用'}</dd><dt>统计时间</dt><dd>{new Date(data.generatedAt).toLocaleString('zh-CN')}</dd></dl>
      <h4>任务状态</h4><ul className="quality-diagnostic-counts">{data.taskStates.map(row=><li key={row.status}>{labels[row.status]??row.status}：{row.count}</li>)}</ul>
      <h4>最新任务阶段结论</h4>{data.quality.length?<div className="quality-diagnostic-table"><table><thead><tr><th>阶段</th><th>结论</th><th>任务数</th></tr></thead><tbody>{data.quality.map(row=><tr key={row.stage+row.decision}><td>{labels[row.stage]??row.stage}</td><td>{labels[row.decision]??row.decision}</td><td>{row.count}</td></tr>)}</tbody></table></div>:<p>暂无质量报告</p>}
      <h4>执行结果未知</h4><ul className="quality-diagnostic-counts">{data.unresolved.map(row=><li key={row.kind}>{labels[row.kind]??row.kind}：{row.count}</li>)}</ul>
      <h4>已记录费用</h4>{data.recordedCosts.length?<ul className="quality-diagnostic-counts">{data.recordedCosts.map(row=><li key={row.currency}>{row.currency} {row.amount}（{row.receipts}条凭据）</li>)}</ul>:<p>暂无费用凭据</p>}
    </>}
  </div></section>;
}
