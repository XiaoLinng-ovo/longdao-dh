import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm,symlink,truncate,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {verifyCorpusMedia} from '../scripts/lib/fission-corpus-media.mts';

function fixture(){
  const run={analysis:'unknown',delivery:'unknown',transcript:null,elapsedMs:null,corrections:[],charges:[],costComplete:false,criticalFactViolations:null};
  return {version:2,cohortId:'fixture',authorizationRef:'fixture-only',kind:'synthetic',frozenAt:'2026-11-30T00:00:00Z',baselineVersion:'old',optimizedVersion:'new',
    samples:['one','two'].map(id=>({id,sourceSha256:createHash('sha256').update(id).digest('hex'),durationSeconds:30,normalMaterial:true,tags:[],expectedTranscript:null,
      baseline:run,optimized:run,blindPreference:'unassessed',entityAnnotations:[],blindDimensions:Object.fromEntries(['hook','benefitConnection','spokenNaturalness','demonstration','cameraExecution','rhythm','productConsistency'].map(k=>[k,'unassessed']))}))};
}
test('all sources including unknown outcomes are byte verified without claiming authorization or quality',async()=>{
  const root=await mkdtemp(join(tmpdir(),'fission-corpus-'));
  try{
    for(const id of ['one','two'])await writeFile(join(root,id),id);
    const corpus=fixture(),index={version:1,files:[{id:'one',path:'one'},{id:'two',path:'two'}]};
    const result=await verifyCorpusMedia(corpus,index,root);
    assert.equal(result.checkedFiles,2);assert.equal(result.totalBytes,6);
    for(const key of ['authorizationVerified','qualityVerified','productionApproval','durationVerified','mediaDecodingVerified'] as const)assert.equal(result[key],false);
    assert.deepEqual(await verifyCorpusMedia(corpus,{...index,files:[...index.files].reverse()},root),result);
    assert.ok(!JSON.stringify(result).includes(root));assert.ok(!JSON.stringify(result).includes('sourceSha256'));
    for(const bad of [[],[index.files[0],index.files[0]],[index.files[0],{id:'unknown',path:'two'}]])
      await assert.rejects(verifyCorpusMedia(corpus,{version:1,files:bad},root));
    for(const path of ['../two','/two','C:/two','one/../two','one\\two','https://test.invalid/two','./two','two\u0000'])
      await assert.rejects(verifyCorpusMedia(corpus,{version:1,files:[index.files[0],{id:'two',path}]},root));
    await writeFile(join(root,'two'),'changed');await assert.rejects(verifyCorpusMedia(corpus,index,root));
    await writeFile(join(root,'two'),'');await assert.rejects(verifyCorpusMedia(corpus,index,root));
    await truncate(join(root,'two'),262144001);await assert.rejects(verifyCorpusMedia(corpus,index,root));
    await assert.rejects(verifyCorpusMedia(corpus,{...index,extra:true},root));
  }finally{await rm(root,{recursive:true,force:true});}
});
test('resolved directory links outside the selected root are refused',async()=>{
  const root=await mkdtemp(join(tmpdir(),'fission-corpus-')),outside=await mkdtemp(join(tmpdir(),'fission-outside-'));
  try{
    await writeFile(join(root,'one'),'one');await writeFile(join(outside,'two'),'two');
    await symlink(outside,join(root,'linked'),process.platform==='win32'?'junction':'dir');
    await assert.rejects(verifyCorpusMedia(fixture(),{version:1,files:[{id:'one',path:'one'},{id:'two',path:'linked/two'}]},root));
  }finally{await rm(root,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});
test('CLI emits no sensitive paths on failure and refuses overwriting evidence',async()=>{
  const root=await mkdtemp(join(tmpdir(),'fission-corpus-cli-'));
  try{
    const corpus=join(root,'corpus.json'),index=join(root,'index.json'),output=join(root,'report.json');
    await writeFile(corpus,JSON.stringify(fixture()));await writeFile(index,JSON.stringify({version:1,files:[{id:'one',path:'one'},{id:'two',path:'two'}]}));
    for(const id of ['one','two'])await writeFile(join(root,id),id);
    const args=['--import','tsx','scripts/verify-fission-corpus-media.mts','--corpus',corpus,'--index',index,'--root',root,'--output',output];
    assert.equal(spawnSync(process.execPath,args,{encoding:'utf8',windowsHide:true}).status,0);
    const duplicate=spawnSync(process.execPath,args,{encoding:'utf8',windowsHide:true});assert.equal(duplicate.status,1);
    assert.equal(duplicate.stderr.trim(),'FISSION_CORPUS_MEDIA_VERIFICATION_FAILED');assert.equal(duplicate.stdout,'');
    const report=JSON.parse(await readFile(output,'utf8'));assert.equal(report.checkedFiles,2);assert.equal(report.productionApproval,false);
    await writeFile(index,'{"version":1,"files":[]}');
    const missing=spawnSync(process.execPath,args.slice(0,-2),{encoding:'utf8',windowsHide:true});
    assert.equal(missing.status,1);assert.equal(missing.stdout,'');assert.equal(missing.stderr.trim(),'FISSION_CORPUS_MEDIA_VERIFICATION_FAILED');
  }finally{await rm(root,{recursive:true,force:true});}
});
