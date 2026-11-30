import { useEffect,useRef,useState } from 'react';
import { Plus,RefreshCw,Save,X } from 'lucide-react';
import { productFactsApi,type ProductFact } from '../../services/product-facts-api';
import { captureRequestIdentity } from '../../services/request-identity';
import { useResourceScope } from '../resource-center/useSavedResourceAssets';
import {ProductFactSources} from './ProductFactSources';

const statuses={candidate:'待核实',verified:'已核实',conflict:'存在冲突',revoked:'已撤销'};
const sources={catalog:'商品目录', 'authorized-document':'授权资料','first-party':'商家一手资料','operator-confirmed':'人工确认'};
const localDate=(value:string)=>{const date=new Date(value);return Number.isFinite(date.getTime())?new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16):'';};
const isoDate=(value:string)=>value?new Date(value).toISOString():'';

export function ProductFactsPanel({productId,skuKey,disabled,onSkuChange,onDirtyChange,onSaved}:{productId:string;skuKey:string;disabled:boolean;onSkuChange:(key:string)=>void;onDirtyChange:(dirty:boolean)=>void;onSaved:()=>void|Promise<void>}){
  const scope=useResourceScope();
  return <ProductFactsEditor key={scope+productId} {...{productId,skuKey,disabled,onSkuChange,onDirtyChange,onSaved}}/>;
}
function ProductFactsEditor({productId,skuKey,disabled,onDirtyChange,onSaved}:Parameters<typeof ProductFactsPanel>[0]){
  const [canEdit,setCanEdit]=useState(false);
  const [sourcesMounted,setSourcesMounted]=useState(false),[sourceDirty,setSourceDirty]=useState(false);
  const [records,setRecords]=useState<ProductFact[]>([]),[draft,setDraft]=useState<ProductFact|null>(null),[loading,setLoading]=useState(true),[working,setWorking]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const owner=useRef<ReturnType<typeof captureRequestIdentity>|null>(null),alive=useRef(false),pending=useRef(false);
  useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;};},[productId]);
  useEffect(()=>()=>onDirtyChange(false),[onDirtyChange]);
  useEffect(()=>{onDirtyChange(Boolean(draft)||working||sourceDirty);},[draft,working,sourceDirty,onDirtyChange]);
  async function load(){
    setLoading(true);setError('');
    try{if(!owner.current)owner.current=captureRequestIdentity();owner.current.assertCurrent();const result=await productFactsApi.list(productId,owner.current.identity??undefined);if(alive.current){setRecords(result.records);setCanEdit(result.canEdit===true);}}
    catch(cause){if(alive.current)setError(cause instanceof Error?cause.message:'商品事实读取失败');}
    finally{if(alive.current)setLoading(false);}
  }
  const edit=(patch:Partial<ProductFact>)=>{setMessage('');setDraft(current=>current?{...current,...patch}:null);};
  const add=()=>{const now=new Date().toISOString();setMessage('');setError('');setDraft({id:crypto.randomUUID(),skuKey,attribute:'',value:'',unit:'',factText:'',sourceKind:'operator-confirmed',sourceRef:'',observedAt:now,validFrom:now,validUntil:null,dynamic:false,status:'candidate',revision:0});};
  async function save(){
    if(!draft||pending.current||disabled||!canEdit)return;
    if(!draft.attribute.trim()||!draft.value.trim()||!draft.factText.trim()||!draft.sourceRef.trim()||!draft.observedAt||!draft.validFrom||(draft.dynamic&&!draft.validUntil)){setError('请补齐属性、值、原句、来源及有效时间；动态事实必须有截止时间');return;}
    pending.current=true;setWorking(true);setError('');setMessage('');
    try{
      owner.current?.assertCurrent();const result=await productFactsApi.save(productId,draft,owner.current?.identity??undefined);
      if(!alive.current)return;
      setDraft(null);setRecords(current=>{const fact={...draft,revision:result.revision};return current.some(item=>item.id===fact.id)?current.map(item=>item.id===fact.id?fact:item):[...current,fact];});
      await onSaved();if(alive.current)setMessage('商品事实已保存');
    }catch(cause){if(alive.current)setError(cause instanceof Error?cause.message:'商品事实保存失败');}
    finally{pending.current=false;if(alive.current)setWorking(false);}
  }
  const scoped=records.filter(record=>record.skuKey===''||record.skuKey===skuKey);
  const textField=(label:string,key:'skuKey'|'attribute'|'value'|'unit'|'factText'|'sourceRef',maxLength:number)=><label>{label}<input maxLength={maxLength} value={draft?.[key]??''} onChange={e=>edit({[key]:e.target.value})}/></label>;
  return <section className="product-facts-panel" aria-label="商品事实与SKU">
    <header><h4>商品事实与SKU</h4><button type="button" className="btn outline small" title="刷新商品事实" aria-label="刷新商品事实" disabled={loading||working||Boolean(draft)||sourceDirty} onClick={()=>void load()}><RefreshCw size={16}/></button></header>
    {loading?<p role="status">正在读取商品事实</p>:<div className="product-facts-table"><table><thead><tr><th>事实原句</th><th>SKU</th><th>来源</th><th>状态</th><th>有效期</th><th>操作</th></tr></thead><tbody>{scoped.map(record=><tr key={record.id}><td>{record.factText}</td><td>{record.skuKey||'通用'}</td><td>{sources[record.sourceKind]}<br/>{record.sourceRef}</td><td>{statuses[record.status]}</td><td>{record.validUntil?new Date(record.validUntil).toLocaleString():'长期'}</td><td><button type="button" className="btn outline small" disabled={disabled||!canEdit||working||Boolean(draft)||sourceDirty} onClick={()=>{setDraft({...record});setError('');setMessage('');}}>编辑</button></td></tr>)}</tbody></table>{!scoped.length&&<p>暂无适用事实记录</p>}</div>}
    {!draft&&<button type="button" className="btn outline small" disabled={disabled||!canEdit||loading||working||sourceDirty} onClick={add}><Plus size={16}/>添加事实</button>}
    {draft&&<form onSubmit={event=>{event.preventDefault();void save();}}><fieldset disabled={disabled||!canEdit||working}><legend>{draft.revision?'编辑事实':'新增事实'}</legend><div className="product-facts-form">
      {textField('SKU标识','skuKey',120)}{textField('属性','attribute',100)}{textField('属性值','value',400)}{textField('单位','unit',40)}{textField('事实原句','factText',400)}
      <label>来源类型<select aria-label="来源类型" value={draft.sourceKind} onChange={e=>edit({sourceKind:e.target.value as ProductFact['sourceKind']})}>{Object.entries(sources).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>
      {textField('来源凭据','sourceRef',500)}
      <label>采集时间<input type="datetime-local" value={localDate(draft.observedAt)} onChange={e=>edit({observedAt:isoDate(e.target.value)})}/></label>
      <label>生效时间<input type="datetime-local" value={localDate(draft.validFrom)} onChange={e=>edit({validFrom:isoDate(e.target.value)})}/></label>
      <label>截止时间<input type="datetime-local" value={draft.validUntil?localDate(draft.validUntil):''} onChange={e=>edit({validUntil:e.target.value?isoDate(e.target.value):null})}/></label>
      <label>核实状态<select aria-label="核实状态" value={draft.status} onChange={e=>edit({status:e.target.value as ProductFact['status']})}>{Object.entries(statuses).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>
      <label className="product-fact-dynamic"><input type="checkbox" checked={draft.dynamic} onChange={e=>edit({dynamic:e.target.checked})}/>动态事实</label>
    </div><div className="product-facts-actions"><button type="button" className="btn outline" onClick={()=>{setDraft(null);setError('');}}><X size={16}/>取消</button><button type="submit" className="btn primary"><Save size={16}/>{working?'保存中':'保存事实'}</button></div></fieldset></form>}
    <details className="product-fact-source-details" onToggle={event=>{if(event.currentTarget.open)setSourcesMounted(true);}}><summary>授权目录与资料来源</summary>{sourcesMounted&&<ProductFactSources {...{productId,skuKey}} disabled={disabled||loading||working||Boolean(draft)} onDirtyChange={setSourceDirty} onSaved={async()=>{await load();await onSaved();}}/>}</details>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
  </section>;
}
