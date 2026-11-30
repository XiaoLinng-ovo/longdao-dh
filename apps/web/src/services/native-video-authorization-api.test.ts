import {describe,it,expect} from 'vitest';
import {validateNativeVideoAuthorizationSettings} from './native-video-authorization-api';
const fixture={version:1,workspaceId:'a',revision:0,protocol:'dashscope-video-url-v1',evidenceAuthenticityVerified:false,continuousMotionVerified:false,automaticEnrollment:false,selection:null,authorization:null};
describe('视频语义授权读取契约',()=>{
  it('明确未配置不等于自动授权',()=>expect(validateNativeVideoAuthorizationSettings(fixture,'a')).toEqual(fixture));
  it.each([undefined,null,[],{...fixture,workspaceId:'b'},{...fixture,revision:1},{...fixture,authorization:undefined},{...fixture,selection:undefined},{...fixture,evidenceAuthenticityVerified:true},{...fixture,continuousMotionVerified:true},{...fixture,automaticEnrollment:true},{...fixture,selection:{sourceConfigId:'invalid'}}])('拒绝不完整或伪造结果 %j',value=>expect(()=>validateNativeVideoAuthorizationSettings(value,'a')).toThrow());
});
