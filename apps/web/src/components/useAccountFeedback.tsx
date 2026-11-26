import { useCallback, useEffect, useState } from 'react';

export function useAccountFeedback() {
  const [message,setMessage]=useState<{text:string;error:boolean;sequence:number}|null>(null);
  useEffect(()=>{if(!message)return;const timer=window.setTimeout(()=>setMessage(null),3500);return()=>clearTimeout(timer);},[message]);
  const notify=useCallback((text:string,error=false)=>setMessage({text,error,sequence:Date.now()}),[]);
  return {notify,
    toast:message?<div className="toast" role={message.error?'alert':'status'}>{message.text}</div>:null};
}
