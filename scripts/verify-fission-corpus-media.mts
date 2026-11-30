import {open,writeFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {verifyCorpusMedia} from './lib/fission-corpus-media.mts';

async function readJson(path:string){
  const file=await open(path,'r'),parts:Buffer[]=[];let size=0;
  try{
    const stat=await file.stat();if(!stat.isFile()||stat.size>16*1024*1024)throw new Error('INPUT_INVALID');
    for await(const part of file.createReadStream({autoClose:false})){
      size+=part.length;if(size>16*1024*1024)throw new Error('INPUT_INVALID');parts.push(part);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
  }finally{await file.close();}
}
try{
  const {values}=parseArgs({options:{corpus:{type:'string'},index:{type:'string'},root:{type:'string'},output:{type:'string'}},strict:true,allowPositionals:false});
  if(!values.corpus||!values.index||!values.root)throw new Error('ARGUMENTS_REQUIRED');
  const report=await verifyCorpusMedia(await readJson(values.corpus),await readJson(values.index),values.root);
  const text=JSON.stringify(report,null,2)+'\n';
  if(values.output)await writeFile(values.output,text,{flag:'wx'});else process.stdout.write(text);
}catch{
  process.stderr.write('FISSION_CORPUS_MEDIA_VERIFICATION_FAILED\n');process.exitCode=1;
}
