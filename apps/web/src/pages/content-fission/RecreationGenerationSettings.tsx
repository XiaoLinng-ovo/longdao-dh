import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useRef, useState } from 'react';
import { Upload, X } from 'lucide-react';
import type { RecreationOptions } from '../../app/types';
import { originalFissionApi, originalVideoTargetDurations } from '../../services/fission-pipeline-api';
import { apiBaseUrl } from '../../services/api-config';
import { ReferenceImagePreview } from './ReferenceImagePreview';
import { recreationLanguageLabels } from './recreation-options';
import { ResourcePickerButton } from '../../components/ResourcePickerButton';

type Props={value:RecreationOptions;disabled:boolean;onChange:(value:RecreationOptions)=>void;onDirtyChange:(dirty:boolean)=>void};
export function RecreationGenerationSettings({value,disabled,onChange,onDirtyChange}:Props){
  const [uploading,setUploading]=useState(false),[selectBrand,setSelectBrand]=useState(false),[error,setError]=useFailureState('生成设置', true);
  const alive=useRef(true),dirty=useRef(onDirtyChange);dirty.current=onDirtyChange;
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;dirty.current(false);};},[]);
  useEffect(()=>{dirty.current(uploading||selectBrand);},[uploading,selectBrand]);
  const patch=(next:Partial<RecreationOptions>)=>onChange({...value,...next});
  const durations=[...new Set([...originalVideoTargetDurations,value.durationSeconds])].sort((a,b)=>a-b);
  return <section className="recreation-generation-settings" aria-label="本条素材生成设置">
    <h4>生成设置</h4>
    <fieldset disabled={disabled||uploading} className="recreation-settings-fields">
      <label>视频时长<select aria-label="视频时长" className="ui-select" value={value.durationSeconds} onChange={e=>patch({durationSeconds:Number(e.target.value)})}>{durations.map(seconds=><option key={seconds} value={seconds}>{seconds} 秒</option>)}</select></label>
      <label>时长模式<select aria-label="时长模式" className="ui-select" value={value.timingMode??'preserve-native'} onChange={e=>patch({timingMode:e.target.value as RecreationOptions['timingMode']})}><option value="preserve-native">原声优先</option><option value="strict">严格定长</option></select></label>
      <label>画面比例<select aria-label="画面比例" className="ui-select" value={value.aspectRatio} onChange={e=>patch({aspectRatio:e.target.value as RecreationOptions['aspectRatio']})}>{['9:16','16:9','1:1','3:4','4:3'].map(ratio=><option key={ratio}>{ratio}</option>)}</select></label>
      <label>输出分辨率<select aria-label="输出分辨率" className="ui-select" value={value.resolution} onChange={e=>patch({resolution:e.target.value as RecreationOptions['resolution']})}><option value="480p">480p 导出</option><option value="720p">720p 导出</option><option value="1080p">1080p 导出</option></select></label>
      <label>口播与字幕语言<select aria-label="口播与字幕语言" className="ui-select" value={value.language} onChange={e=>{const language=e.target.value as RecreationOptions['language'];patch({language,...(language!=='zh-CN'?{voiceover:false}:{})});}}>{Object.entries(recreationLanguageLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <label>镜头衔接<select aria-label="镜头衔接" className="ui-select" value={value.transitionMode} onChange={e=>patch({transitionMode:e.target.value as RecreationOptions['transitionMode']})}><option value="cut">普通切镜</option><option value="tail-reference">尾帧参考接续</option></select></label>
      <label className="recreation-setting-toggle"><input type="checkbox" checked={value.voiceover} disabled={value.language!=='zh-CN'} onChange={e=>patch({voiceover:e.target.checked})}/>中文配音</label>
      <label className="recreation-setting-toggle"><input type="checkbox" checked={value.soundEffects} onChange={e=>patch({soundEffects:e.target.checked})}/>转场音效</label>
      <label className="recreation-setting-toggle"><input type="checkbox" checked={value.preserveBrand||selectBrand} onChange={e=>{setError('');const selecting=e.target.checked&&!value.brandAssetId;if(selecting)dirty.current(true);setSelectBrand(selecting);if(!e.target.checked){const {brandAssetId:_id,...rest}=value;onChange({...rest,preserveBrand:false});}}}/>保留品牌标识</label>
      {(selectBrand||value.preserveBrand)&&<div className="recreation-brand-picker">
        {value.brandAssetId&&<ReferenceImagePreview src={apiBaseUrl.replace(/\/$/,'')+'/api/v1/assets/'+encodeURIComponent(value.brandAssetId)+'/content'} alt="品牌标识"/>}
        <label className="btn outline"><Upload size={16}/>{uploading?'上传中…':'上传已授权的品牌图片'}<input aria-label="上传品牌图片" type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>8*1024*1024){setError('请选择 8MB 以内的 PNG、JPEG 或 WebP 图片');return;}dirty.current(true);setUploading(true);setError('');void originalFissionApi.uploadImage(file).then(id=>{if(alive.current){onChange({...value,preserveBrand:true,brandAssetId:id});setSelectBrand(false);}}).catch(e=>{if(alive.current)setError(e instanceof Error?e.message:'品牌图片上传失败');}).finally(()=>{if(alive.current)setUploading(false);});}}/></label>
        <ResourcePickerButton purpose="brand-image" maxItems={1} disabled={disabled || uploading} excludedAssetIds={value.brandAssetId ? [value.brandAssetId] : []} onSelect={(items, signal) => {
          signal.throwIfAborted(); if (!alive.current) return;
          onChange({ ...value, preserveBrand: true, brandAssetId: items[0].assetId }); setSelectBrand(false); setError('');
        }} />
        {selectBrand&&<button type="button" className="icon-btn" aria-label="取消品牌图片" title="取消品牌图片" onClick={()=>setSelectBrand(false)}><X size={16}/></button>}
      </div>}
    </fieldset>
    {value.language!=='zh-CN'&&<p role="status">外语配音尚未验证，当前生成外语字幕视频。</p>}
    {error&&<p role="alert" className="form-error">{error}</p>}
  </section>;
}
