import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mediaFromDetail,progressiveMediaUrl,videoIdFromUrl} from '../scripts/douyin-player-media.mts';

test('extracts IDs only from supported Douyin URLs',()=>{
 assert.equal(videoIdFromUrl('https://www.douyin.com/video/12345'),'12345');
 assert.equal(videoIdFromUrl('https://www.douyin.com/?modal_id=12345'),'12345');
 assert.equal(videoIdFromUrl('https://notdouyin.com/video/12345'),undefined);
});
test('rejects blob and segmented streams',()=>{
 for(const url of ['blob:https://www.douyin.com/abc','https://example.com/dash/v1','https://example.com/index.m3u8','https://example.com/a.mpd'])assert.equal(progressiveMediaUrl(url),undefined);
});
test('never substitutes recommended or unidentified videos',()=>{
 const video={playApi:'https://example.com/a.mp4'};
 assert.equal(mediaFromDetail({awemeId:'999',video},'123'),undefined);
 assert.equal(mediaFromDetail({video},'123'),undefined);
 assert.equal(mediaFromDetail({aweme_id:'123',images:[{}],video},'123'),undefined);
});
test('picks highest-quality progressive SSR stream',()=>{
 assert.equal(mediaFromDetail({awemeId:'123',video:{bitRateList:[{qualityType:100,playApi:'https://example.com/dash/1'},{qualityType:20,playAddr:[{url:'https://example.com/high.mp4'}]},{qualityType:10,playApi:'https://example.com/low.mp4'}]}},'123'),'https://example.com/high.mp4');
});
test('supports detail API snake_case fields and fallback play address',()=>{
 assert.equal(mediaFromDetail({aweme_id:'123',video:{bit_rate:[{quality_type:20,play_addr:{url_list:['blob:bad','https://example.com/api.mp4']}}]}},'123'),'https://example.com/api.mp4');
 assert.equal(mediaFromDetail({aweme_id:'123',video:{play_addr:{url_list:['https://example.com/default.mp4']}}},'123'),'https://example.com/default.mp4');
});
