import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { validateTranscript, transcribeSpeech, synthesizeSpeech, type SpeechConfig } from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import { renderSourceRemix, validateRemixShots, remixSubtitles } from '../apps/server/src/infrastructure/source-remix.ts';
import { inspectMedia, extractSpeechAudio, mediaTool } from '../apps/server/src/infrastructure/speech-media.ts';

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const run = (args: string[]) => execFileSync(ffmpeg, ['-v','error',...args], { maxBuffer: 8*1024*1024, timeout: 30000, windowsHide: true });
const shots = [
  { sourceStartSeconds: 0, sourceEndSeconds: 1, voiceover: '这是新的配音和字幕', sellingPoint: '测试色彩' },
  { sourceStartSeconds: 1, sourceEndSeconds: 2, voiceover: '第二个镜头保留原画面', sellingPoint: '原素材' },
];

test('ASR requires real ordered segment timestamps and remix requires source-bounded shots', () => {
  assert.deepEqual(validateTranscript({segments:[{start:0,end:1,text:' Test '}]},2).segments,[{start:0,end:1,text:'Test'}]);
  for (const value of [{text:'no timestamps'}, {segments:[]}, {segments:[{start:1,end:3,text:'outside'}]},
    {segments:[{start:1,end:2,text:'second'},{start:0,end:1,text:'first'}]}]) assert.throws(() => validateTranscript(value,2));
  assert.throws(() => validateRemixShots([],2));
  assert.throws(() => validateRemixShots(shots,NaN));
  assert.throws(() => validateRemixShots([{...shots[0],sourceEndSeconds:5}],2));
  assert.equal(validateRemixShots(shots,2).length,2);
  const subtitles=remixSubtitles([{...shots[0],voiceover:'{\\pos(0,0)}hello',outputStartSeconds:0,outputEndSeconds:1}]);
  assert.ok(!subtitles.includes('{\\pos'));
});

test('actual source footage + replacement speech + burned captions produce a decodable MP4', {timeout:120000}, async () => {
  const wav=run(['-f','lavfi','-i','sine=frequency=440:duration=1','-ar','24000','-f','wav','pipe:1']);
  let mode='ok',ttsCalls=0,asrCalls=0;
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=Buffer.concat(chunks).toString();
    if(mode==='fail'){res.statusCode=403;res.end('upstream secret should not escape');return;}
    if(req.url==='/v1/audio/transcriptions'){
      asrCalls++;assert.ok(body.includes('verbose_json'));assert.ok(body.includes('timestamp_granularities[]'));
      res.setHeader('content-type','application/json');res.end(JSON.stringify({segments:[{start:0,end:1,text:'fixture audio'}]}));
    }else{
      ttsCalls++;const request=JSON.parse(body);assert.equal(request.response_format,'wav');
      res.setHeader('content-type','audio/wav');res.end(mode==='invalid'?'not audio':wav);
    }
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const config:SpeechConfig={configId:'',baseUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}`,apiKey:'fixture-secret',transcriptionModel:'whisper-fixture',speechModel:'tts-fixture',voice:'alloy'};
  const directory=await mkdtemp(join(tmpdir(),'longdao-remix-test-'));
  try{
    const source=run(['-f','lavfi','-i','color=c=red:s=320x240:r=24:d=2','-f','lavfi','-i','sine=frequency=880:duration=2',
      '-vf','drawbox=x=0:y=120:w=320:h=120:color=blue:t=fill','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
    const extracted=await extractSpeechAudio(source);
    assert.ok(extracted.buffer.length>1000);
    const transcript=await transcribeSpeech(config,extracted.buffer,2.1);
    assert.equal(transcript.model,'whisper-fixture');assert.equal(asrCalls,1);
    const rendered=await renderSourceRemix({source,shots,speech:config});
    assert.equal(ttsCalls,2);assert.equal(rendered.timeline.length,2);assert.equal(rendered.subtitleTiming,'sentence-estimated');
    const path=join(directory,'out.mp4');await writeFile(path,rendered.buffer);
    const media=await inspectMedia(path,true);
    assert.ok(media.streams.some(s=>s.codec_type==='audio'));assert.ok(media.streams.some(s=>s.codec_type==='video'));
    assert.ok(media.duration>=2 && media.duration<3);
    const image=await sharp(rendered.poster!).raw().toBuffer({resolveWithObject:true});
    const pixel=(x:number,y:number)=>[...image.data.subarray((y*image.info.width+x)*image.info.channels,(y*image.info.width+x)*image.info.channels+3)];
    assert.ok(pixel(360,450)[0]>180,'original red source pixel must remain');
    assert.ok(pixel(360,750)[2]>180,'original blue source pixel must remain');
    let white=0;for(let y=980;y<1140;y++)for(let x=100;x<620;x++){const p=pixel(x,y);if(p.every(v=>v>200))white++;}
    assert.ok(white>60,'captions must be burned into actual pixels');
    const samples=await mediaTool(ffmpeg,['-v','error','-i',path,'-vn','-ac','1','-ar','8000','-f','f32le','pipe:1']);
    function energy(f:number){let sin=0,cos=0;for(let i=0;i<samples.length/4;i++){const n=samples.readFloatLE(i*4);sin+=n*Math.sin(i*2*Math.PI*f/8000);cos+=n*Math.cos(i*2*Math.PI*f/8000);}return sin*sin+cos*cos;}
    assert.ok(energy(440)>energy(880)*20,'new voice must replace the original 880Hz audio');
    await mkdir('artifacts',{recursive:true});await writeFile('artifacts/fission-pipeline-fixture.mp4',rendered.buffer);await writeFile('artifacts/fission-pipeline-fixture.png',rendered.poster!);
    const trial = await renderSourceRemix({ source, shots, speech: config, durationSeconds: 5 });
    assert.ok(Math.abs(trial.durationSeconds - 5) < 0.15);
    assert.ok(Math.abs(trial.timeline.at(-1)!.outputEndSeconds - 5) < 0.15);
    mode='fail';await assert.rejects(()=>synthesizeSpeech(config,'test'),e=>e instanceof Error && e.message.includes('HTTP 403')&&!e.message.includes('secret'));
    mode='invalid';await assert.rejects(()=>synthesizeSpeech(config,'test'),/WAV/);
    const silent=run(['-f','lavfi','-i','color=c=red:s=160x120:d=1','-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
    await assert.rejects(()=>extractSpeechAudio(silent),/没有音轨/);
  }finally{await rm(directory,{recursive:true,force:true});await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
