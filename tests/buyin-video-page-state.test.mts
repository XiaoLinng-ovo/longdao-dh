import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { videoPageState } from '../apps/server/src/modules/buyin-video-downloader.ts';

function state(text:string,options:{video?:boolean;captcha?:boolean;host?:string;path?:string}={}){
  return runInNewContext(`(${videoPageState.toString()})()`,{
    location:{hostname:options.host??'www.douyin.com',pathname:options.path??'/video/123456'},
    document:{body:{innerText:text},querySelectorAll:()=>options.captcha?[{checkVisibility:()=>true}]:[],
      querySelector:()=>options.video?{}:null},
  });
}
test('only explicit missing video pages are terminal; login, verification and transient failures are not',()=>{
  for(const text of ['你要找的视频不存在','你要找的视频不见了','视频已删除','该视频已被作者删除','该作品已下架']){
    assert.equal(state(text),'unavailable',text);
    assert.equal(state(text,{video:true}),'unavailable');
    assert.equal(state(text+'\n安全验证'),'interaction');
    assert.equal(state(text,{captcha:true}),'interaction');
    assert.equal(state(text,{host:'passport.douyin.com'}),'interaction');
    assert.equal(state(text,{path:'/'}),false);
  }
  for(const text of ['网络超时','暂时无法观看','视频加载失败','视频不存在怎么办？','介绍视频已删除的原因'])assert.equal(state(text),false,text);
  assert.equal(state('正常视频',{video:true}),'video');
});
