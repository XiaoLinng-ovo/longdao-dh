import {open,realpath,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname,isAbsolute,relative,resolve,sep} from 'node:path';
import {parseArgs} from 'node:util';
import {reconcileFissionSupplierCosts,validateSupplierReconciliation} from './lib/fission-supplier-reconciliation.mts';

const {values}=parseArgs({options:{input:{type:'string'},output:{type:'string'}},strict:true,allowPositionals:false});
if(!values.input)throw new Error('Usage: node --import tsx scripts/reconcile-fission-supplier-costs.mts --input <local-manifest.json> [--output <new-report.json>]');
async function boundedRead(path:string,limit:number){
  const file=await open(path,'r'),chunks:Buffer[]=[];let size=0;
  try{
    const stat=await file.stat();if(!stat.isFile()||stat.size>limit)throw new Error('FISSION_SUPPLIER_FILE_INVALID');
    for await(const chunk of file.createReadStream({autoClose:false})){size+=chunk.length;if(size>limit)throw new Error('FISSION_SUPPLIER_FILE_TOO_LARGE');chunks.push(chunk);}
    return Buffer.concat(chunks);
  }finally{await file.close();}
}
const inputPath=await realpath(values.input),directory=dirname(inputPath);
const input=validateSupplierReconciliation(JSON.parse((await boundedRead(inputPath,16*1024*1024)).toString('utf8')));
const documents=new Map<string,string>();let totalBytes=0;
for(const invoice of input.invoices){
  if(documents.has(invoice.documentPath))continue;
  const path=await realpath(resolve(directory,invoice.documentPath)),within=relative(directory,path);
  if(isAbsolute(within)||within==='..'||within.startsWith('..'+sep))throw new Error('FISSION_SUPPLIER_DOCUMENT_OUTSIDE_INPUT_DIRECTORY');
  const bytes=await boundedRead(path,16*1024*1024);totalBytes+=bytes.length;
  if(totalBytes>128*1024*1024)throw new Error('FISSION_SUPPLIER_DOCUMENT_BUDGET_EXCEEDED');
  documents.set(invoice.documentPath,createHash('sha256').update(bytes).digest('hex'));
}
const report=JSON.stringify(reconcileFissionSupplierCosts(input,documents),null,2)+'\n';
if(values.output)await writeFile(values.output,report,{flag:'wx'});else process.stdout.write(report);
