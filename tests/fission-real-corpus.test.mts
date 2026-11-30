import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {selectRealCorpus,inspectRealProbe,verifyDecodeProgress,durationBand} from '../scripts/lib/fission-real-corpus.mts';

const workspace='20000000-0000-0000-0000-000000000001';
const uuid=(i:number)=>'10000000-0000-0000-0000-'+String(i).padStart(12,'0');
const fixture=()=>Array.from({length:80},(_,i)=>({materialId:uuid(i),assetId:uuid(i+100),sourceProductId:String(i%10+1),sourceVideoId:String(i+1),
  bucket:'longdao-assets',objectKey:workspace+'/products/'+uuid(i)+'.mp4',byteSize:'10',declaredChecksum:'a'.repeat(64),durationSeconds:[20,45,90,240][i%4]}));
test('fixed cohort is input-order independent, duration stratified and product balanced',()=>{
  const input=fixture(),snapshot=structuredClone(input),result=selectRealCorpus(input,workspace,60);
  assert.equal(result.length,60);assert.deepEqual(result,selectRealCorpus([...input].reverse(),workspace,60));assert.deepEqual(input,snapshot);
  assert.equal(new Set(result.map(v=>v.materialId)).size,60);assert.equal(new Set(result.map(v=>v.sourceProductId)).size,10);
  for(let b=0;b<4;b++)assert.equal(result.filter(v=>durationBand(v.durationSeconds)===b).length,15);
  assert.equal(selectRealCorpus([...input,{assetId:null}],workspace,60).length,60);
});
test('small duration strata are exhausted without dropping the requested cohort size',()=>{
  const input=fixture().map((v,i)=>({...v,durationSeconds:i<3?298:30}));
  const selected=selectRealCorpus(input,workspace,60);assert.equal(selected.length,60);assert.equal(selected.filter(v=>v.durationSeconds===298).length,3);
});
for(const [field,value] of Object.entries({materialId:'../bad',assetId:'bad',bucket:'other',objectKey:workspace+'/../outside',byteSize:262144001,declaredChecksum:'bad',durationSeconds:NaN,sourceProductId:'https://other'})){
  test('rejects invalid source '+field,()=>{const input=fixture();Object.assign(input[0],{[field]:value});assert.throws(()=>selectRealCorpus(input,workspace,60));});
}
test('rejects duplicate sources, foreign workspace and invalid cohort sizes',()=>{
  const input=fixture();assert.throws(()=>selectRealCorpus([...input,input[0]],workspace,60));
  assert.throws(()=>selectRealCorpus(input,uuid(999),60));
  for(const count of [0,81,101,1.5,NaN])assert.throws(()=>selectRealCorpus(input,workspace,count));
  for(const path of [workspace+'/x\\y',workspace+'/x:y',workspace+'//x'])assert.throws(()=>selectRealCorpus([{...input[0],objectKey:path}],workspace,1));
});
test('actual probe duration drives complete audio chunk coverage, not stale database duration',()=>{
  const result=inspectRealProbe({format:{duration:'298.23'},streams:[{codec_type:'video',width:1080,height:1920},{codec_type:'audio'},{codec_type:'subtitle',codec_name:'mov_text'}]},100);
  assert.equal(result.durationSeconds,298.23);assert.equal(result.audioChunks.at(-1)!.end,298.23);assert.equal(result.hasAudio,true);
  assert.deepEqual(result.subtitleTracks,['mov_text']);
  for(let i=1;i<result.audioChunks.length;i++)assert.equal(result.audioChunks[i].start,result.audioChunks[i-1].end);
  assert.equal(inspectRealProbe({format:{duration:'600'},streams:[{codec_type:'video',width:720,height:1280}]},100).audioChunks.length,24);
});
test('missing audio remains explicit rather than pretending speech is available',()=>{
  assert.equal(inspectRealProbe({format:{duration:'30'},streams:[{codec_type:'video',width:720,height:1280}]},100).hasAudio,false);
});
test('invalid duration, oversized dimensions, empty and over-limit input are blocked',()=>{
  const probe={format:{duration:'30'},streams:[{codec_type:'video',width:720,height:1280}]};
  for(const duration of ['0','601','NaN'])assert.throws(()=>inspectRealProbe({...probe,format:{duration}},100));
  for(const width of [0,4097,1.5])assert.throws(()=>inspectRealProbe({...probe,streams:[{codec_type:'video',width,height:1280}]},100));
  for(const bytes of [0,262144001])assert.throws(()=>inspectRealProbe(probe,bytes));
  assert.throws(()=>inspectRealProbe({...probe,streams:[]},100));
});
test('successful decoder exit must also demonstrate nonempty frames and complete tail',()=>{
  assert.deepEqual(verifyDecodeProgress('frame=300\nout_time_us=10000000\nprogress=end\n',10),{decodedThroughSeconds:10,decodedFrames:300});
  assert.throws(()=>verifyDecodeProgress('frame=300\nout_time_us=10000000\nprogress=end\n',NaN));
  for(const value of ['frame=300\nout_time_us=1000000\nprogress=end','frame=0\nout_time_us=10000000\nprogress=end','frame=300\nout_time_us=10000000\nprogress=continue','progress=end'])
    assert.throws(()=>verifyDecodeProgress(value,10));
});
test('CLI rejects nonlocal storage before creating files and exposes no credentials',()=>{
  const result=spawnSync(process.execPath,['--import','tsx','scripts/prepare-fission-real-corpus.mts','--inventory','not-used','--output','not-created','--authorization-ref','fixture','--count','60'],
    {encoding:'utf8',windowsHide:true,env:{...process.env,STORAGE_ENDPOINT:'https://external.invalid',STORAGE_PROVIDER:'minio',STORAGE_ACCESS_KEY:'private-fixture',STORAGE_SECRET_KEY:'private-fixture'}});
  assert.equal(result.status,1);assert.equal(result.stderr.trim(),'FISSION_REAL_CORPUS_PREPARATION_FAILED');assert.equal(result.stdout,'');
});
