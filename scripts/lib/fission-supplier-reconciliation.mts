import {createHash} from 'node:crypto';

export const supplierReconciliationStages=['reference-asr','reference-ocr','reference-lookup','reference-review','reference-visual','reference-narrative','concept','script','audit','video','speech','output-review'] as const;
const stages=supplierReconciliationStages;
type Stage=typeof stages[number];
type Receipt={id:string;taskId:string;stage:Stage;accountRef:string;providerRequestId:string|null;sourceRequestId:string|null};
type Invoice={accountRef:string;invoiceRef:string;documentPath:string;documentSha256:string;lines:{providerRequestId:string;amount:string;currency:string}[]};
export type SupplierReconciliationInput={version:1;workspaceId:string;cohortId:string;requests:Receipt[];invoices:Invoice[]};
function invalid():never{throw new Error('FISSION_SUPPLIER_RECONCILIATION_INPUT_INVALID');}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function exact(v:unknown,keys:string[]):asserts v is Record<string,unknown>{if(!record(v)||Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k)))invalid();}
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const identifier=(v:unknown)=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}$/.test(v)&&!/^sk[-_]/i.test(v);
const sha=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const amountPattern=/^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,12})?$/;
const scale=10n**12n;
function units(amount:string){const [whole,fraction='']=amount.split('.');return BigInt(whole)*scale+BigInt(fraction.padEnd(12,'0'));}
function decimal(value:bigint){const whole=value/scale,fraction=(value%scale).toString().padStart(12,'0').replace(/0+$/,'');return whole.toString()+(fraction?'.'+fraction:'');}
const key=(account:string,request:string)=>JSON.stringify([account,request]);

export function validateSupplierReconciliation(value:unknown):SupplierReconciliationInput{
  exact(value,['version','workspaceId','cohortId','requests','invoices']);
  if(value.version!==1||!uuid(value.workspaceId)||!identifier(value.cohortId)||!Array.isArray(value.requests)||!value.requests.length||value.requests.length>100000||!Array.isArray(value.invoices)||value.invoices.length>100)invalid();
  const ids=new Set<string>();let lineCount=0;
  for(const receipt of value.requests){
    exact(receipt,['id','taskId','stage','accountRef','providerRequestId','sourceRequestId']);
    if(!uuid(receipt.id)||!uuid(receipt.taskId)||!stages.includes(receipt.stage as Stage)||!identifier(receipt.accountRef)||
      (receipt.providerRequestId!==null&&!identifier(receipt.providerRequestId))||(receipt.sourceRequestId!==null&&!uuid(receipt.sourceRequestId))||ids.has(receipt.id as string))invalid();
    ids.add(receipt.id as string);
  }
  for(const invoice of value.invoices){
    exact(invoice,['accountRef','invoiceRef','documentPath','documentSha256','lines']);
    if(!identifier(invoice.accountRef)||!identifier(invoice.invoiceRef)||!sha(invoice.documentSha256)||typeof invoice.documentPath!=='string'||invoice.documentPath.length>240||
      invoice.documentPath.startsWith('/')||/[\u0000-\u001f\u007f\\:]/.test(invoice.documentPath)||invoice.documentPath.split('/').some(p=>!p.trim()||p==='.'||p==='..')||
      !Array.isArray(invoice.lines)||!invoice.lines.length||(lineCount+=invoice.lines.length)>100000)invalid();
    for(const line of invoice.lines){
      exact(line,['providerRequestId','amount','currency']);
      if(!identifier(line.providerRequestId)||typeof line.amount!=='string'||!amountPattern.test(line.amount)||typeof line.currency!=='string'||!/^[A-Z]{3}$/.test(line.currency))invalid();
    }
  }
  return value as unknown as SupplierReconciliationInput;
}

/** File hashes prove which bytes were reconciled, not the issuer or completeness of an invoice. */
export function reconcileFissionSupplierCosts(value:unknown,documents:ReadonlyMap<string,string>){
  const input=validateSupplierReconciliation(value),receipts=new Map(input.requests.map(r=>[r.id,r])),roots=new Map<string,Receipt>(),resolved=new Map<string,Receipt>();
  const rootFor=(receipt:Receipt)=>{
    const seen=new Set<string>(),path:Receipt[]=[];let current=receipt;
    while(!resolved.has(current.id)){
      if(seen.has(current.id))invalid();seen.add(current.id);path.push(current);
      if(!current.sourceRequestId)break;
      const source=receipts.get(current.sourceRequestId);if(!source)invalid();current=source;
    }
    const root=resolved.get(current.id)??current;
    for(const entry of path){
      if(entry.accountRef!==root.accountRef||entry.stage!==root.stage||(entry.providerRequestId!==null&&entry.providerRequestId!==root.providerRequestId))invalid();
      resolved.set(entry.id,root);
    }
    return root;
  };
  // A copied receipt cannot create another expense, even after multiple recovery generations.
  for(const receipt of input.requests){const root=rootFor(receipt);roots.set(root.id,root);}
  const requests=new Map<string,Receipt>();
  for(const root of roots.values())if(root.providerRequestId!==null){
    const scope=key(root.accountRef,root.providerRequestId);
    if(requests.has(scope))throw new Error('FISSION_SUPPLIER_ORIGINAL_REQUEST_COLLISION');requests.set(scope,root);
  }
  const invoiceKeys=new Map<string,string>(),invoiceHashes=new Set<string>(),billed=new Map<string,{amount:bigint;currency:string}>();
  let duplicateInvoices=0,unmatchedInvoiceLines=0;const unmatched=new Map<string,bigint>();
  for(const invoice of input.invoices){
    if(documents.get(invoice.documentPath)!==invoice.documentSha256)throw new Error('FISSION_SUPPLIER_DOCUMENT_HASH_MISMATCH');
    // Include parsed lines: reusing the same file with a different transcription is a conflict.
    const fingerprint=createHash('sha256').update(JSON.stringify({documentSha256:invoice.documentSha256,lines:[...invoice.lines].sort((a,b)=>a.providerRequestId.localeCompare(b.providerRequestId)||a.currency.localeCompare(b.currency)||a.amount.localeCompare(b.amount))})).digest('hex');
    const invoiceKey=key(invoice.accountRef,invoice.invoiceRef),old=invoiceKeys.get(invoiceKey);
    if(old){if(old!==fingerprint)throw new Error('FISSION_SUPPLIER_INVOICE_CONFLICT');duplicateInvoices++;continue;}
    if(invoiceHashes.has(invoice.documentSha256))throw new Error('FISSION_SUPPLIER_INVOICE_DOCUMENT_REUSED');
    invoiceKeys.set(invoiceKey,fingerprint);invoiceHashes.add(invoice.documentSha256);
    for(const line of invoice.lines){
      const scope=key(invoice.accountRef,line.providerRequestId);
      // This format requires one final total per request. Itemized bills must be normalized first.
      if(billed.has(scope))throw new Error('FISSION_SUPPLIER_REQUEST_BILLED_TWICE');
      const charge={amount:units(line.amount),currency:line.currency};billed.set(scope,charge);
      if(!requests.has(scope)){unmatchedInvoiceLines++;unmatched.set(line.currency,(unmatched.get(line.currency)??0n)+charge.amount);}
    }
  }
  const totals=new Map<string,{amount:bigint;requests:number}>(),perStage=new Map<Stage,{requests:number;matched:number;missing:number}>();
  let matched=0,missingProviderRequestId=0,missingInvoice=0;
  for(const root of roots.values()){
    const stage=perStage.get(root.stage)??{requests:0,matched:0,missing:0};stage.requests++;perStage.set(root.stage,stage);
    const charge=root.providerRequestId===null?undefined:billed.get(key(root.accountRef,root.providerRequestId));
    if(!charge){stage.missing++;if(root.providerRequestId===null)missingProviderRequestId++;else missingInvoice++;continue;}
    stage.matched++;matched++;
    const total=totals.get(charge.currency)??{amount:0n,requests:0};total.amount+=charge.amount;total.requests++;totals.set(charge.currency,total);
  }
  const fingerprint=createHash('sha256').update(JSON.stringify({workspaceId:input.workspaceId,cohortId:input.cohortId,requests:[...input.requests].sort((a,b)=>a.id.localeCompare(b.id)),invoices:[...invoiceKeys.entries()].sort(([a],[b])=>a.localeCompare(b))})).digest('hex');
  return {version:1,cohortId:input.cohortId,inputFingerprint:fingerprint,workspaceFingerprint:createHash('sha256').update(input.workspaceId).digest('hex'),
    receiptCount:input.requests.length,originalRequests:roots.size,inheritedReceipts:input.requests.length-roots.size,matchedRequests:matched,
    missingProviderRequestId,missingInvoice,unmatchedInvoiceLines,duplicateInvoices,verifiedDocumentCount:invoiceHashes.size,
    declaredRequestCensusMatched:matched===roots.size&&unmatchedInvoiceLines===0,
    recordedSupplierCosts:[...totals].sort(([a],[b])=>a.localeCompare(b)).map(([currency,total])=>({currency,amount:decimal(total.amount),requests:total.requests})),
    unmatchedInvoiceCosts:[...unmatched].sort(([a],[b])=>a.localeCompare(b)).map(([currency,amount])=>({currency,amount:decimal(amount)})),
    stages:[...perStage].sort(([a],[b])=>a.localeCompare(b)).map(([stage,count])=>({stage,...count})),
    completePipelineCost:false as const,budgetEnforced:false as const,invoiceAuthenticity:'not-verified' as const,
    limitations:['Only the declared request census and final supplier bill totals are reconciled.','Document hashes verify file identity, not supplier authenticity or an exhaustive census.','Local compute, omitted calls, refunds and pre-submission monetary reservations are not established.']};
}
