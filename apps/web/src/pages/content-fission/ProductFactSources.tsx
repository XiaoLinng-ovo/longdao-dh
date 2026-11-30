import {useEffect,useRef,useState} from 'react';
import {Plus,RefreshCw,Save,Upload,X} from 'lucide-react';
import {productFactSourcesApi,type ProductFactSource,type ProductSourceResult} from '../../services/product-fact-sources-api';
import {captureRequestIdentity} from '../../services/request-identity';

type Props={productId:string;skuKey:string;disabled:boolean;onDirtyChange:(dirty:boolean)=>void;onSaved:()=>void|Promise<void>};
const kinds={catalog:'商品目录','authorized-document':'授权资料','first-party':'商家一手资料'};
const localDate=(value:string)=>{const date=new Date(value);return Number.isFinite(date.getTime())?new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16):'';};
const lines=(value:string)=>value.split(/\r?\n/).map(item=>item.trim()).filter(Boolean);

export function ProductFactSources({productId,skuKey,disabled,onDirtyChange,onSaved}:Props){
  const [sources,setSources]=useState<ProductFactSource[]>([]),[canEdit,setCanEdit]=useState(false),[loading,setLoading]=useState(true),[working,setWorking]=useState(false);
  const [draft,setDraft]=useState<ProductFactSource|null>(null),[skuText,setSkuText]=useState(''),[attributeText,setAttributeText]=useState(''),[commonSku,setCommonSku]=useState(false);
  const [target,setTarget]=useState<ProductFactSource|null>(null),[batch,setBatch]=useState<Record<string,unknown>|null>(null),[result,setResult]=useState<ProductSourceResult|null>(null),[error,setError]=useState('');
  const owner=useRef<ReturnType<typeof captureRequestIdentity>|null>(null),alive=useRef(false),pending=useRef(false),loadSequence=useRef(0);
  useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;loadSequence.current++;};},[productId]);
  useEffect(()=>{onDirtyChange(Boolean(draft)||Boolean(batch)||working);},[draft,batch,working,onDirtyChange]);
  useEffect(()=>()=>onDirtyChange(false),[onDirtyChange]);
  function identity(){owner.current??=captureRequestIdentity();owner.current.assertCurrent();return owner.current.identity??undefined;}
  async function load(){
    const sequence=++loadSequence.current;setLoading(true);setError('');
    try{const response=await productFactSourcesApi.list(productId,identity());identity();if(alive.current&&sequence===loadSequence.current){setSources(response.sources);setCanEdit(response.canEdit===true);}}
    catch(cause){if(alive.current&&sequence===loadSequence.current)setError(cause instanceof Error?cause.message:'来源读取失败');}
    finally{if(alive.current&&sequence===loadSequence.current)setLoading(false);}
  }
  function edit(source:ProductFactSource){setDraft({...source});setSkuText(source.allowedSkuKeys.filter(Boolean).join('\n'));setCommonSku(source.allowedSkuKeys.includes(''));setAttributeText(source.allowedAttributes.join('\n'));setTarget(null);setBatch(null);setResult(null);setError('');}
  async function save(){
    if(!draft||pending.current||disabled||!canEdit)return;
    const allowedSkuKeys=[...lines(skuText),...(commonSku?['']:[])],allowedAttributes=lines(attributeText);
    if(!draft.sourceRef.trim()||!allowedSkuKeys.length||!allowedAttributes.length||!draft.expiresAt){setError('请补齐来源凭据、授权SKU、属性及截止时间');return;}
    if(draft.revision&&!window.confirm('修改此授权将撤销该来源已接纳的事实，需重新同步后才能使用。是否继续？'))return;
    pending.current=true;setWorking(true);setError('');
    try{await productFactSourcesApi.save(productId,{...draft,allowedSkuKeys,allowedAttributes},identity());identity();if(!alive.current)return;setDraft(null);await load();if(alive.current)await onSaved();}
    catch(cause){if(alive.current)setError(cause instanceof Error?cause.message:'来源授权保存失败');}
    finally{pending.current=false;if(alive.current)setWorking(false);}
  }
  async function readFile(file:File){
    if(pending.current||disabled||!canEdit||!target)return;
    pending.current=true;setWorking(true);setError('');setBatch(null);setResult(null);
    try{
      identity();if(!file.size||file.size>256*1024)throw new Error('同步文件必须为非空JSON，且不超过256KB');
      const parsed:unknown=JSON.parse(await file.text());identity();
      if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('同步文件必须为结构化JSON对象');
      const body=parsed as Record<string,unknown>;
      if(typeof body.requestKey!=='string'||body.requestKey.length!==36||!Number.isSafeInteger(body.expectedSourceRevision)||!Number.isSafeInteger(body.expectedSequence)||!Array.isArray(body.facts)||!Array.isArray(body.revokeKeys))throw new Error('同步文件缺少请求号、授权版本、来源序号或事实列表');
      if(alive.current)setBatch(body);
    }catch(cause){if(alive.current)setError(cause instanceof SyntaxError?'同步文件不是有效JSON':cause instanceof Error?cause.message:'同步文件读取失败');}
    finally{pending.current=false;if(alive.current)setWorking(false);}
  }
  async function ingest(){
    if(!target||!batch||pending.current||disabled||!canEdit)return;
    pending.current=true;setWorking(true);setError('');
    try{const response=await productFactSourcesApi.ingest(productId,target.id,batch,identity());identity();if(!alive.current)return;setResult(response);setBatch(null);await load();if(alive.current)await onSaved();}
    catch(cause){if(alive.current)setError(cause instanceof Error?cause.message:'来源同步失败');}
    finally{pending.current=false;if(alive.current)setWorking(false);}
  }
  const locked=disabled||working||Boolean(draft)||Boolean(batch);
  return <section className="product-fact-sources" aria-label="授权资料来源">
    <header><h4>授权资料来源</h4><button type="button" className="btn outline small" title="刷新资料来源" aria-label="刷新资料来源" disabled={loading||locked} onClick={()=>void load()}><RefreshCw size={16}/></button></header>
    {loading?<p role="status">正在读取资料来源</p>:<div className="product-facts-table"><table><thead><tr><th>来源凭据</th><th>授权范围</th><th>有效期</th><th>状态</th><th>版本 / 同步序号</th><th>操作</th></tr></thead><tbody>{sources.map(source=>{
      const active=source.status==='active'&&Date.parse(source.expiresAt)>Date.now();
      return <tr key={source.id}><td>{kinds[source.sourceKind]}<br/>{source.sourceRef}</td><td>{source.allowedSkuKeys.map(key=>key||'通用').join('、')}<br/>{source.allowedAttributes.join('、')}</td><td>{new Date(source.expiresAt).toLocaleString()}</td><td>{source.status==='revoked'?'已撤销':active?'有效':'已过期'}</td><td>{source.revision} / {source.sequence}</td><td><button type="button" className="btn outline small" disabled={!canEdit||locked} onClick={()=>edit(source)}>编辑授权</button><button type="button" className="btn outline small" disabled={!canEdit||locked||!active} onClick={()=>{setTarget(source);setBatch(null);setResult(null);setError('');}}><Upload size={16}/>导入目录</button></td></tr>;
    })}</tbody></table>{!sources.length&&<p>暂无授权来源</p>}</div>}
    {!draft&&<button type="button" className="btn outline small" disabled={!canEdit||loading||locked} onClick={()=>edit({id:crypto.randomUUID(),sourceKind:'catalog',sourceRef:'',allowedSkuKeys:skuKey?[skuKey]:[],allowedAttributes:[],expiresAt:new Date(Date.now()+30*86400000).toISOString(),status:'active',revision:0,sequence:0})}><Plus size={16}/>新增来源授权</button>}
    {draft&&<form onSubmit={event=>{event.preventDefault();void save();}}><fieldset disabled={disabled||working||!canEdit}><legend>{draft.revision?'编辑来源授权':'新增来源授权'}</legend><div className="product-facts-form">
      <label>资料类型<select value={draft.sourceKind} onChange={event=>setDraft({...draft,sourceKind:event.target.value as ProductFactSource['sourceKind']})}>{Object.entries(kinds).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select></label>
      <label>来源授权凭据<input maxLength={180} value={draft.sourceRef} onChange={event=>setDraft({...draft,sourceRef:event.target.value})}/></label>
      <label>授权SKU<textarea aria-label="授权SKU" value={skuText} onChange={event=>setSkuText(event.target.value)} maxLength={12100}/></label>
      <label>授权属性<textarea aria-label="授权属性" value={attributeText} onChange={event=>setAttributeText(event.target.value)} maxLength={10100}/></label>
      <label>来源截止时间<input type="datetime-local" value={localDate(draft.expiresAt)} onChange={event=>setDraft({...draft,expiresAt:event.target.value?new Date(event.target.value).toISOString():''})}/></label>
      <label className="product-fact-dynamic"><input type="checkbox" checked={commonSku} onChange={event=>setCommonSku(event.target.checked)}/>包含商品通用事实</label>
      <label className="product-fact-dynamic"><input type="checkbox" checked={draft.status==='active'} onChange={event=>setDraft({...draft,status:event.target.checked?'active':'revoked'})}/>允许来源同步</label>
    </div><div className="product-facts-actions"><button type="button" className="btn outline" onClick={()=>{setDraft(null);setError('');}}><X size={16}/>取消来源编辑</button><button type="submit" className="btn primary"><Save size={16}/>{working?'保存中':'保存来源授权'}</button></div></fieldset></form>}
    {target&&!draft&&<fieldset disabled={disabled||working||!canEdit}><legend>目录同步 · {target.sourceRef}</legend>
      <label>来源同步文件<input type="file" accept=".json,application/json" onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void readFile(file);}}/></label>
      {batch&&<><dl><dt>授权版本</dt><dd>{String(batch.expectedSourceRevision)}</dd><dt>同步起始序号</dt><dd>{String(batch.expectedSequence)}</dd><dt>更新事实</dt><dd>{(batch.facts as unknown[]).length}</dd><dt>撤销事实</dt><dd>{(batch.revokeKeys as unknown[]).length}</dd></dl><button type="button" className="btn primary" onClick={()=>void ingest()}><Upload size={16}/>{working?'同步中':'确认同步目录'}</button></>}
      <button type="button" className="btn outline" onClick={()=>{setTarget(null);setBatch(null);setResult(null);setError('');}}><X size={16}/>取消目录同步</button>
    </fieldset>}
    {result&&<p role="status">{result.reused?'已取回原同步回执':'目录同步完成'} · 第 {result.sequence} 次 · 更新 {result.imported.length} 条 · 撤销 {result.revoked.length} 条</p>}
    {working&&<p role="status">正在保存资料来源</p>}{error&&<p role="alert">{error}</p>}
  </section>;
}
