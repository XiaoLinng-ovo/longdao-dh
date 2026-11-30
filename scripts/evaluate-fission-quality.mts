import { open,writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { evaluateFissionQuality } from './lib/fission-quality-evaluation.mts';

const {values}=parseArgs({options:{input:{type:'string'},output:{type:'string'}},strict:true,allowPositionals:false});
if(!values.input)throw new Error('Usage: node --import tsx scripts/evaluate-fission-quality.mts --input <local-corpus.json> [--output <new-report.json>]');
const handle=await open(values.input,'r'),chunks:Buffer[]=[];let size=0;
try{
  if((await handle.stat()).size>16*1024*1024)throw new Error('FISSION_EVALUATION_FILE_TOO_LARGE');
  for await(const chunk of handle.createReadStream({autoClose:false})){
    size+=chunk.length;if(size>16*1024*1024)throw new Error('FISSION_EVALUATION_FILE_TOO_LARGE');chunks.push(chunk);
  }
}finally{await handle.close();}
const report=JSON.stringify(evaluateFissionQuality(JSON.parse(Buffer.concat(chunks).toString('utf8'))),null,2)+'\n';
if(values.output)await writeFile(values.output,report,{flag:'wx'});
else process.stdout.write(report);
