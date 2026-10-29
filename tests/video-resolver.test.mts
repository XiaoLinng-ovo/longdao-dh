import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeVideoPage, extractVideoUrl, resolveVideoPage } from '../apps/server/src/infrastructure/video-resolver.ts';

test('only canonical Douyin video pages reach the dedicated extractor, stripping tracking parameters',async()=>{
 assert.equal(normalizeVideoPage('https://douyin.com/video/7683428705448968625/?tracking=1'),'https://www.douyin.com/video/7683428705448968625');
 for(const value of ['http://www.douyin.com/video/7683428705448968625','https://www.douyin.com.evil.test/video/7683428705448968625','https://user:password@www.douyin.com/video/7683428705448968625','https://www.douyin.com:444/video/7683428705448968625','https://127.0.0.1/video/7683428705448968625','https://www.douyin.com/live/7683428705448968625','https://buyin.jinritemai.com/dashboard','https://v.douyin.com/123/']) {
  await assert.rejects(()=>resolveVideoPage(value),/暂不支持自动解析/);
 }
});
test('extractor output must be a direct HTTP media file, never a playlist or an executable URL',()=>{
 const url='https://v.example.douyinvod.com/video.mp4?signature=example';
 assert.equal(extractVideoUrl({url,vcodec:'h264',protocol:'https'}),url);
 for(const output of [null,{},[],{url:'file:///secret'},{url:'https://user:password@example.com/file.mp4'},{url,_type:'playlist'},{url,vcodec:'none'},{url,protocol:'m3u8_native'},{url,protocol:'http_dash_segments'}])assert.throws(()=>extractVideoUrl(output));
});
test('a missing parser fails with a manual recovery path, never requests browser cookies',async()=>{
 const previous=process.env.YT_DLP_PATH;
 process.env.YT_DLP_PATH='longdao-missing-video-resolver-for-test';
 try{await assert.rejects(()=>resolveVideoPage('https://www.douyin.com/video/7683428705448968625'),/解析器不可用.*downloads:setup.*上传/);}
 finally{if(previous===undefined)delete process.env.YT_DLP_PATH;else process.env.YT_DLP_PATH=previous;}
});
