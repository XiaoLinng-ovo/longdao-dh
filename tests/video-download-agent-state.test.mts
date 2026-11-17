import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openBrowserJob,requeueOnBrowserDisconnect} from '../scripts/video-download-agent-state.mts';

test('closed browser never claims a queued video',async()=>{
 let claims=0;
 await assert.rejects(openBrowserJob({newPage:async()=>{throw new Error('browser closed');}},async()=>{claims++;return {id:'video'};}));
 assert.equal(claims,0);
});

test('opens the page before claiming and closes it when the queue is empty',async()=>{
 const events:string[]=[];
 const result=await openBrowserJob({newPage:async()=>{events.push('open');return {close:async()=>{events.push('close');}};}},async()=>{events.push('claim');return undefined;});
 assert.equal(result,undefined);
 assert.deepEqual(events,['open','claim','close']);
});

test('claim error closes the page without swallowing the error',async()=>{
 let closed=false;const error=new Error('database unavailable');
 await assert.rejects(openBrowserJob({newPage:async()=>({close:async()=>{closed=true;}})},async()=>{throw error;}),error);
 assert.equal(closed,true);
});

test('connection failures return the owned job to the queue',async()=>{
 let releases=0;
 assert.equal(await requeueOnBrowserDisconnect(new Error('browserContext.newPage: Target page, context or browser has been closed'),true,async()=>{releases++;}),true);
 assert.equal(await requeueOnBrowserDisconnect(new Error('download interrupted'),false,async()=>{releases++;}),true);
 assert.equal(releases,2);
});

test('content failures stay failed instead of looping in the queue',async()=>{
 let releases=0;
 assert.equal(await requeueOnBrowserDisconnect(new Error('video not available'),true,async()=>{releases++;}),false);
 assert.equal(releases,0);
});
