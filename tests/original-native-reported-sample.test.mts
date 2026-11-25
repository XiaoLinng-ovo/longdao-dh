import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {renderOriginalScenes} from '../apps/server/src/infrastructure/original-renderer.ts';
import {LEGACY_ORIGINAL_EXECUTION_POLICY} from '../apps/server/src/infrastructure/original-execution.ts';

const sample=new URL('../.local/reports/real-native-20261123/shot-1.mp4',import.meta.url);

test('reported original clip completes with saved captions despite its recorded ASR mismatch',
  {skip:!existsSync(sample),timeout:60000},async t=>{
    // Uses already-paid local media and the recorded transcript; no live ASR or video requests.
    t.mock.method(globalThis,'fetch',async()=>{throw new Error('Network forbidden in reported-sample regression');});
    const voiceover='运动日常，也想穿得合心意。这件男士针织长袖，先看整体，再看细节。';
    const actual='运动日常也想穿的核心衣 这件男士针织长袖 先看整体 再看细节';
    let calls=0;
    const output=await renderOriginalScenes({size:'360x640',shots:[{index:1,durationSeconds:8,visual:'Existing saved first shot',videoPrompt:'Unchanged saved prompt',
      voiceover,subtitle:voiceover,sellingPoint:'',factIds:[],camera:'',transition:'',soundEffect:''}],
      generate:async()=>{calls++;return {bytes:await readFile(sample),providerJobId:'existing-sample-job',generatedAssetId:'existing-sample-asset',generatedSeconds:8};},
      nativeAudio:{model:'existing-seedance-sample',executionPolicy:LEGACY_ORIGINAL_EXECUTION_POLICY,
        transcribe:async()=>({text:actual,segments:[{start:0,end:7.5,text:actual}]})},
    });
    assert.equal(calls,1);assert.ok(output.buffer.length>1000);
    assert.equal(output.nativeScriptValidation,'warning');assert.equal(output.subtitleTiming,'saved-text');
    assert.equal(output.timeline[0].savedCaptions?.map(c=>c.voiceover).join(''),voiceover);
    assert.equal(output.timeline[0].nativeWarnings?.[0].code,'ORIGINAL_NATIVE_SCRIPT_MISMATCH');
    assert.equal(output.audioIntegrity.status,'verified');assert.equal(output.assemblyIntegrity.status,'verified');
  });
