import type { RecreationOptions } from '../../app/types';
export const recreationLanguageLabels:Record<RecreationOptions['language'],string>={'zh-CN':'简体中文','en-US':'英语','ja-JP':'日语'};
export const fallbackRecreationOptions:RecreationOptions={version:1,durationSeconds:5,aspectRatio:'9:16',resolution:'720p',targetPlatform:'general',language:'zh-CN',voiceover:true,soundEffects:false,preserveBrand:false,transitionMode:'cut'};
export function recreationOptionsSummary(options:RecreationOptions){
  return [options.durationSeconds+' 秒',options.timingMode==='strict'?'严格定长':'原声优先',options.aspectRatio,options.resolution+' 导出',recreationLanguageLabels[options.language],options.voiceover?'中文配音':'无配音',options.soundEffects?'转场音效':'无音效',options.preserveBrand?'品牌图标':'无品牌叠加',options.transitionMode==='tail-reference'?'尾帧接续':'普通切镜'].join(' · ');
}
export function sameRecreationOptions(a:RecreationOptions|undefined,b:RecreationOptions|undefined){
  if(!a||!b)return a===b;
  return Object.keys(fallbackRecreationOptions).every(key=>a[key as keyof RecreationOptions]===b[key as keyof RecreationOptions])&&a.brandAssetId===b.brandAssetId&&(a.timingMode??'preserve-native')===(b.timingMode??'preserve-native');
}
