import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {reconcileFissionSupplierCosts,validateSupplierReconciliation,type SupplierReconciliationInput} from '../scripts/lib/fission-supplier-reconciliation.mts';

const bill=Buffer.from('Synthetic final supplier invoice, not a real bill.');
const hash=createHash('sha256').update(bill).digest('hex');
const documents=()=>new Map([['invoice.txt',hash]]);
function fixture():SupplierReconciliationInput{
  return {version:1,workspaceId:randomUUID(),cohortId:'synthetic-reconciliation',requests:[{id:randomUUID(),taskId:randomUUID(),stage:'video',accountRef:'private-account-a',providerRequestId:'provider-private-001',sourceRequestId:null}],
    invoices:[{accountRef:'private-account-a',invoiceRef:'private-invoice-1',documentPath:'invoice.txt',documentSha256:hash,lines:[{providerRequestId:'provider-private-001',amount:'0.000000000001',currency:'USD'}]}]};
}
test('supplier totals retain twelve decimal precision, explicit zero and separate currencies',()=>{
  const input=fixture();
  for(const [amount,currency]of [['999999999999999999.999999999999','USD'],['0','USD'],['0.01','CNY']]){
    const id=randomUUID();input.requests.push({...input.requests[0],id,providerRequestId:id});input.invoices[0].lines.push({providerRequestId:id,amount,currency});
  }
  const report=reconcileFissionSupplierCosts(input,documents());
  assert.deepEqual(report.recordedSupplierCosts,[{currency:'CNY',amount:'0.01',requests:1},{currency:'USD',amount:'1000000000000000000',requests:3}]);
  assert.equal(report.matchedRequests,4);assert.equal(report.declaredRequestCensusMatched,true);
  assert.equal(report.completePipelineCost,false);assert.equal(report.budgetEnforced,false);assert.equal(report.invoiceAuthenticity,'not-verified');
});
test('reference lookup invoices stay independent of review costs and recovery never doubles the charge',()=>{
  const input=fixture(),original=input.requests[0];original.stage='reference-lookup';
  input.requests.push({...original,id:randomUUID(),taskId:randomUUID(),providerRequestId:null,sourceRequestId:original.id});
  input.requests.push({...original,id:randomUUID(),stage:'reference-review',providerRequestId:'review-request'});
  input.invoices[0].lines.push({providerRequestId:'review-request',amount:'0.2',currency:'USD'});
  const report=reconcileFissionSupplierCosts(input,documents());
  assert.equal(report.originalRequests,2);assert.equal(report.inheritedReceipts,1);
  assert.deepEqual(report.stages,[{stage:'reference-lookup',requests:1,matched:1,missing:0},{stage:'reference-review',requests:1,matched:1,missing:0}]);
  assert.deepEqual(report.recordedSupplierCosts,[{currency:'USD',amount:'0.200000000001',requests:2}]);
  assert.equal(report.completePipelineCost,false);assert.equal(report.invoiceAuthenticity,'not-verified');
  input.requests[1].stage='reference-review';assert.throws(()=>reconcileFissionSupplierCosts(input,documents()),/INPUT_INVALID/);
});
test('inherited paid requests across recovery tasks are counted only once',()=>{
  const input=fixture(),original=input.requests[0];
  const child={...original,id:randomUUID(),taskId:randomUUID(),sourceRequestId:original.id,providerRequestId:null};
  input.requests.push(child,{...child,id:randomUUID(),sourceRequestId:child.id,providerRequestId:original.providerRequestId});
  const report=reconcileFissionSupplierCosts(input,documents());assert.equal(report.originalRequests,1);assert.equal(report.inheritedReceipts,2);assert.equal(report.recordedSupplierCosts[0].amount,'0.000000000001');
});
test('unknown request ids and absent bill lines stay missing rather than becoming zero',()=>{
  const input=fixture();input.requests.push({...input.requests[0],id:randomUUID(),providerRequestId:null},{...input.requests[0],id:randomUUID(),providerRequestId:'unbilled-request'});
  const report=reconcileFissionSupplierCosts(input,documents());assert.equal(report.missingProviderRequestId,1);assert.equal(report.missingInvoice,1);assert.equal(report.declaredRequestCensusMatched,false);
  assert.deepEqual(report.stages,[{stage:'video',requests:3,matched:1,missing:2}]);
});
test('unmatched account-scoped lines are reported separately and never attributed to this cohort',()=>{
  const input=fixture();input.invoices[0].accountRef='different-account';
  const report=reconcileFissionSupplierCosts(input,documents());assert.equal(report.matchedRequests,0);assert.equal(report.missingInvoice,1);assert.equal(report.unmatchedInvoiceLines,1);
  assert.deepEqual(report.recordedSupplierCosts,[]);assert.deepEqual(report.unmatchedInvoiceCosts,[{currency:'USD',amount:'0.000000000001'}]);
});
test('identical imported invoices deduplicate but transcription or amount conflicts fail closed',()=>{
  const input=fixture();input.invoices.push(structuredClone(input.invoices[0]));
  const report=reconcileFissionSupplierCosts(input,documents());assert.equal(report.duplicateInvoices,1);assert.equal(report.verifiedDocumentCount,1);assert.equal(report.matchedRequests,1);
  input.invoices[1].lines[0].amount='1';assert.throws(()=>reconcileFissionSupplierCosts(input,documents()),/INVOICE_CONFLICT/);
});
test('a document cannot be relabeled as a second invoice and one original cannot be billed twice',()=>{
  const input=fixture();input.invoices.push({...structuredClone(input.invoices[0]),invoiceRef:'renamed'});
  assert.throws(()=>reconcileFissionSupplierCosts(input,documents()),/DOCUMENT_REUSED/);
  input.invoices[1].documentPath='second.txt';input.invoices[1].documentSha256='a'.repeat(64);
  assert.throws(()=>reconcileFissionSupplierCosts(input,new Map([...documents(),['second.txt','a'.repeat(64)]])),/REQUEST_BILLED_TWICE/);
});
test('source chains reject missing roots, cycles, changed account, stage or upstream request identity',()=>{
  for(const mutation of [
    (input:SupplierReconciliationInput)=>input.requests[1].sourceRequestId=randomUUID(),
    (input:SupplierReconciliationInput)=>input.requests[0].sourceRequestId=input.requests[1].id,
    (input:SupplierReconciliationInput)=>input.requests[1].accountRef='foreign-account',
    (input:SupplierReconciliationInput)=>input.requests[1].stage='script',
    (input:SupplierReconciliationInput)=>input.requests[1].providerRequestId='different-request',
  ]){
    const input=fixture();input.requests.push({...input.requests[0],id:randomUUID(),sourceRequestId:input.requests[0].id});mutation(input);
    assert.throws(()=>reconcileFissionSupplierCosts(input,documents()),/INPUT_INVALID/);
  }
});
test('independent roots sharing an upstream identity fail instead of silently dropping one expense',()=>{
  const input=fixture();input.requests.push({...input.requests[0],id:randomUUID()});
  assert.throws(()=>reconcileFissionSupplierCosts(input,documents()),/ORIGINAL_REQUEST_COLLISION/);
});
test('hash evidence is required for the exact document bytes',()=>{
  assert.throws(()=>reconcileFissionSupplierCosts(fixture(),new Map()),/DOCUMENT_HASH_MISMATCH/);
  assert.throws(()=>reconcileFissionSupplierCosts(fixture(),new Map([['invoice.txt','a'.repeat(64)]])),/DOCUMENT_HASH_MISMATCH/);
});
test('strict schema rejects guessed costs, scientific notation, negatives, excess precision and foreign fields',()=>{
  for(const value of [0,null,-1,'-0.1','1e-3','NaN','0.0000000000001','1000000000000000000','01.1']){
    const input:any=fixture();input.invoices[0].lines[0].amount=value;assert.throws(()=>validateSupplierReconciliation(input),/INPUT_INVALID/);
  }
  const input:any=fixture();input.invoices[0].lines[0].estimated=true;assert.throws(()=>validateSupplierReconciliation(input),/INPUT_INVALID/);
  delete input.invoices[0].lines[0].estimated;input.workspaceId='foreign';assert.throws(()=>validateSupplierReconciliation(input),/INPUT_INVALID/);
  for(const path of ['../bill.json','C:/bill.json','/bill.json','https://bill.json','a/../bill.json','a//bill.json']){
    const data=fixture();data.invoices[0].documentPath=path;assert.throws(()=>validateSupplierReconciliation(data),/INPUT_INVALID/);
  }
});
test('report fingerprints are order stable, changed evidence changes fingerprint, sensitive identifiers stay private',()=>{
  const input=fixture();input.requests.push({...input.requests[0],id:randomUUID(),stage:'script',providerRequestId:null});
  const report=reconcileFissionSupplierCosts(input,documents()),text=JSON.stringify(report);
  for(const privateValue of [input.workspaceId,input.requests[0].taskId,input.requests[0].id,'private-account-a','provider-private-001','private-invoice-1','invoice.txt',hash])assert.ok(!text.includes(privateValue));
  assert.equal(report.inputFingerprint,reconcileFissionSupplierCosts({...input,requests:[...input.requests].reverse()},documents()).inputFingerprint);
  input.invoices[0].lines[0].amount='0.02';assert.notEqual(report.inputFingerprint,reconcileFissionSupplierCosts(input,documents()).inputFingerprint);
});
test('long inheritance chains are resolved without recursion or quadratic repeated scans',()=>{
  const input=fixture();for(let i=1;i<10000;i++)input.requests.push({...input.requests[0],id:randomUUID(),sourceRequestId:input.requests[i-1].id});input.requests.reverse();
  const report=reconcileFissionSupplierCosts(input,documents());assert.equal(report.originalRequests,1);assert.equal(report.inheritedReceipts,9999);
});
test('offline CLI verifies local files, never overwrites a report and does not need database or provider access',()=>{
  const directory=mkdtempSync(join(tmpdir(),'supplier-reconciliation-'));
  try{
    const input=fixture(),path=join(directory,'input.json'),output=join(directory,'report.json');
    input.invoices[0].documentPath='\u8d26\u5355 \u539f\u59cb.txt';
    writeFileSync(path,JSON.stringify(input));writeFileSync(join(directory,input.invoices[0].documentPath),bill);
    const args=['--import','tsx','scripts/reconcile-fission-supplier-costs.mts','--input',path,'--output',output];
    const env={...process.env,DATABASE_URL:'postgresql://invalid',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'};
    execFileSync(process.execPath,args,{env,windowsHide:true,timeout:20000});const first=readFileSync(output,'utf8');assert.equal(JSON.parse(first).matchedRequests,1);
    assert.notEqual(spawnSync(process.execPath,args,{env,windowsHide:true,timeout:20000}).status,0);assert.equal(readFileSync(output,'utf8'),first);
    writeFileSync(join(directory,input.invoices[0].documentPath),'changed invoice');assert.notEqual(spawnSync(process.execPath,args.slice(0,-2),{env,windowsHide:true,timeout:20000}).status,0);
  }finally{rmSync(directory,{recursive:true,force:true});}
});
test('CLI does not follow an invoice directory junction outside its manifest directory',()=>{
  const directory=mkdtempSync(join(tmpdir(),'supplier-path-')),outside=mkdtempSync(join(tmpdir(),'supplier-outside-'));
  try{
    writeFileSync(join(outside,'invoice.txt'),bill);symlinkSync(outside,join(directory,'outside'),process.platform==='win32'?'junction':'dir');
    const input=fixture();input.invoices[0].documentPath='outside/invoice.txt';const path=join(directory,'input.json');writeFileSync(path,JSON.stringify(input));
    const result=spawnSync(process.execPath,['--import','tsx','scripts/reconcile-fission-supplier-costs.mts','--input',path],{windowsHide:true,timeout:20000});
    assert.notEqual(result.status,0);assert.match(result.stderr.toString(),/DOCUMENT_OUTSIDE_INPUT_DIRECTORY/);
  }finally{rmSync(directory,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});
