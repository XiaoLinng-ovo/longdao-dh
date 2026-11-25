import {apiBaseUrl} from './api-config';
import {fetchApiJson} from './api-json';

export type NativeSpeechReviewShot={assetId:string;variant:number;shot:number;url:string;receiptKey:string|null;expected:string;actual:string;verdict:string;canApprove:boolean;
  approval:{id:string;reviewedBy:string;createdAt:string;note:string}|null};
export type NativeSpeechReview={taskId:string;status:string;shots:NativeSpeechReviewShot[]};
async function request<T>(taskId:string,body?:unknown,signal?:AbortSignal):Promise<T> {
  const {response,body:result}=await fetchApiJson<{data:T;error?:{message?:string}}>(apiBaseUrl.replace(/[/]$/,'')+'/api/v1/generation-tasks/'+encodeURIComponent(taskId)+'/native-speech-review',{
    method:body?'POST':'GET',credentials:'include',signal,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
  });
  if(!response.ok||result.error)throw new Error(result.error?.message??'原声复核请求失败');
  return result.data;
}
export const nativeSpeechReviewApi={
  get:(id:string,signal?:AbortSignal)=>request<NativeSpeechReview>(id,undefined,signal),
  save:(id:string,body:{assetId:string;receiptKey:string|null;action:'approve'|'recheck';listened?:boolean;note?:string},signal?:AbortSignal)=>request<{saved:boolean}>(id,body,signal),
};
