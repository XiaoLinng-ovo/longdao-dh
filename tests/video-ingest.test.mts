import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { classifyVideoUrl, downloadPublicVideo, extractVideoPoster, inspectVideoFile, isPublicAddress } from '../apps/server/src/infrastructure/video-ingest.ts';
import { renderProductVideo } from '../apps/server/src/infrastructure/media-renderer.ts';

test('downloader rejects non-public addresses, credentials and unsafe protocols before connecting', async () => {
 for (const ip of ['127.0.0.1','10.1.2.3','192.168.1.1','169.254.169.254','100.64.0.1','::1','::ffff:127.0.0.1','fc00::1','fe80::1','2001:db8::1']) assert.equal(isPublicAddress(ip),false,ip);
 for (const ip of ['8.8.8.8','1.1.1.1','2606:4700:4700::1111']) assert.equal(isPublicAddress(ip),true,ip);
 for (const url of ['http://127.0.0.1/video.mp4','http://[::1]/video.mp4','http://192.168.1.1/video.mp4','file:///C:/secret','https://user:pass@example.com/v.mp4','http://8.8.8.8:1234/v.mp4']) await assert.rejects(()=>downloadPublicVideo(url));
 assert.equal(classifyVideoUrl('https://www.douyin.com/video/123'),'browser');
 assert.equal(classifyVideoUrl('https://media.example.com/a.mp4?signature=x'),'direct');
 assert.equal(classifyVideoUrl('https://v.example.douyinvod.com/play/?id=x'),'direct');
});
test('actual MP4 passes full decode and checksum while HTML, random bytes and truncated video fail', { timeout:60000 }, async () => {
 const media=await renderProductVideo({scenes:[{headline:'Download verification',subline:'Synthetic file',bullets:['No provider call'],publishCopy:'Fixture'}],options:{seconds:3,fps:12,width:360,height:640}});
 const checked=await inspectVideoFile(media.buffer);
 const poster=await extractVideoPoster(checked.buffer,'http://127.0.0.1/missing.jpg');
 assert.equal(poster.source,'video-frame');assert.equal(poster.mimeType,'image/jpeg');
 assert.equal(poster.width,360);assert.equal(poster.height,640);
 assert.ok(poster.byteSize>0);assert.equal(poster.buffer.readUInt16BE(0),0xffd8);
 assert.equal(poster.checksum,createHash('sha256').update(poster.buffer).digest('hex'));
 assert.equal(checked.width,360);assert.equal(checked.height,640);assert.ok(checked.durationSeconds>=2.9);
 assert.equal(checked.byteSize,checked.buffer.length);
 assert.equal(checked.checksum,createHash('sha256').update(checked.buffer).digest('hex'));
 for (const bytes of [Buffer.alloc(0),Buffer.from('<html>Login required</html>'),Buffer.from('not a video'),media.buffer.subarray(0,Math.floor(media.buffer.length/2))]) await assert.rejects(()=>inspectVideoFile(bytes));
});
