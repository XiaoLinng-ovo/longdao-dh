import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecreationOptions } from '../../app/types';
import { RecreationGenerationSettings } from './RecreationGenerationSettings';
import { fallbackRecreationOptions, sameRecreationOptions } from './recreation-options';
const {uploadImage}=vi.hoisted(()=>({uploadImage:vi.fn()}));
vi.mock('../../services/fission-pipeline-api',async original=>({...await original<typeof import('../../services/fission-pipeline-api')>(),originalFissionApi:{uploadImage}}));
vi.mock('./ReferenceImagePreview',()=>({ReferenceImagePreview:({alt}:{alt:string})=><span>{alt}</span>}));
vi.mock('../../components/ResourcePickerButton', async () => ({ ResourcePickerButton: (await import('../../test/resource-picker-double')).ResourcePickerButtonDouble }));
function setup(disabled=false,initial=fallbackRecreationOptions){const changed=vi.fn(),dirty=vi.fn();function Harness(){const [value,setValue]=useState<RecreationOptions>(initial);return <RecreationGenerationSettings value={value} disabled={disabled} onChange={next=>{changed(next);setValue(next);}} onDirtyChange={dirty}/>;}render(<Harness/>);return {changed,dirty};}
describe('独立复刻生成设置',()=>{
  beforeEach(()=>vi.resetAllMocks());
  it('默认原声优先，严格定长必须显式选择且影响草稿确认',()=>{
    const {changed}=setup();
    expect(screen.getByLabelText('时长模式')).toHaveValue('preserve-native');
    expect(changed).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('时长模式'),{target:{value:'strict'}});
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({timingMode:'strict'}));
    expect(sameRecreationOptions(fallbackRecreationOptions,{...fallbackRecreationOptions,timingMode:'strict'})).toBe(false);
    expect(sameRecreationOptions(fallbackRecreationOptions,{...fallbackRecreationOptions,timingMode:'preserve-native'})).toBe(true);
  });
  it('移除模型说明和镜头生成计划，保留可操作的生成设置',()=>{
    setup();
    expect(screen.queryByText(/视频模型|本地等比适配|模型原生画质/)).not.toBeInTheDocument();
    expect(screen.queryByText('镜头生成计划')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('分段预案')).not.toBeInTheDocument();
    expect(screen.queryByText(/严格首尾帧|接口能力未确认/)).not.toBeInTheDocument();
    for(const label of ['视频时长','画面比例','输出分辨率','镜头衔接'])expect(screen.getByLabelText(label)).toBeEnabled();
  });
  it('binds the reused brand asset to this draft without uploading', async () => {
    const { changed, dirty } = setup();
    fireEvent.click(screen.getByLabelText('保留品牌标识'));
    fireEvent.click(screen.getByRole('button', { name: 'pick-brand-image' }));
    await waitFor(() => expect(changed).toHaveBeenCalledWith(expect.objectContaining({ preserveBrand: true, brandAssetId: 'asset-picked' })));
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false));
    expect(uploadImage).not.toHaveBeenCalled();
  });
  it('各设置使用本条草稿回调，切换外语自动停用未经验证的配音',()=>{
    const {changed}=setup();
    for(const [label,value]of [['视频时长','15'],['画面比例','1:1'],['输出分辨率','480p'],['口播与字幕语言','en-US'],['镜头衔接','tail-reference']])fireEvent.change(screen.getByLabelText(label),{target:{value}});
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({durationSeconds:15,aspectRatio:'1:1',resolution:'480p',targetPlatform:'general',language:'en-US',voiceover:false,transitionMode:'tail-reference'}));
    expect(screen.getByLabelText('中文配音')).toBeDisabled();expect(screen.getByLabelText('中文配音')).not.toBeChecked();
    fireEvent.click(screen.getByLabelText('转场音效'));expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({soundEffects:true}));
  });
  it('品牌开关未上传前不保存无效配置并标记脏状态，上传成功才绑定图片',async()=>{
    const {changed,dirty}=setup();fireEvent.click(screen.getByLabelText('保留品牌标识'));
    expect(changed).not.toHaveBeenCalled();expect(dirty).toHaveBeenLastCalledWith(true);
    fireEvent.change(screen.getByLabelText('上传品牌图片'),{target:{files:[new File(['bad'],'brand.gif',{type:'image/gif'})]}});
    expect(screen.getByRole('alert')).toHaveTextContent('8MB');expect(uploadImage).not.toHaveBeenCalled();
    uploadImage.mockResolvedValue('10000000-0000-4000-8000-000000000001');
    fireEvent.change(screen.getByLabelText('上传品牌图片'),{target:{files:[new File(['png'],'brand.png',{type:'image/png'})]}});
    await waitFor(()=>expect(changed).toHaveBeenCalledWith(expect.objectContaining({preserveBrand:true,brandAssetId:'10000000-0000-4000-8000-000000000001'})));
    await waitFor(()=>expect(dirty).toHaveBeenLastCalledWith(false));
    fireEvent.click(screen.getByLabelText('保留品牌标识'));
    expect(changed.mock.calls.at(-1)![0]).not.toHaveProperty('brandAssetId');expect(changed.mock.calls.at(-1)![0].preserveBrand).toBe(false);
  });
  it('取消和失败保留明确状态，执行期间锁定所有参数',async()=>{
    const {changed,dirty}=setup();fireEvent.click(screen.getByLabelText('保留品牌标识'));uploadImage.mockRejectedValue(new Error('上传失败'));
    fireEvent.change(screen.getByLabelText('上传品牌图片'),{target:{files:[new File(['png'],'brand.png',{type:'image/png'})]}});
    expect(await screen.findByRole('alert')).toHaveTextContent('上传失败');expect(changed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'取消品牌图片'}));expect(dirty).toHaveBeenLastCalledWith(false);
  });
  it('三档分辨率均可保存，移除平台分类且不改写历史平台参数',()=>{
    const {changed}=setup(false,{...fallbackRecreationOptions,targetPlatform:'tiktok'});
    const resolution=screen.getByLabelText('输出分辨率') as HTMLSelectElement;
    expect(Array.from(resolution.options,option=>option.value)).toEqual(['480p','720p','1080p']);
    expect(resolution).toHaveValue('720p');expect(screen.queryByLabelText('发布平台')).not.toBeInTheDocument();
    expect(changed).not.toHaveBeenCalled();
    for(const value of ['480p','1080p','720p']){
      fireEvent.change(resolution,{target:{value}});
      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({resolution:value,targetPlatform:'tiktok'}));
    }
  });
  it('执行中任务禁用生成设置',()=>{setup(true);for(const label of ['视频时长','画面比例','输出分辨率','口播与字幕语言','镜头衔接','中文配音','转场音效','保留品牌标识'])expect(screen.getByLabelText(label)).toBeDisabled();});
});

