export type RequestIdentity = {userId:string;workspaceId:string|null};
let current:RequestIdentity|null|undefined;
let revision=0;
const key=(identity:RequestIdentity|null|undefined)=>JSON.stringify(identity);
export function setRequestIdentity(identity:RequestIdentity|null|undefined){
  if(key(current)!==key(identity)){current=identity;revision++;}
}
export function captureRequestIdentity(expected?:RequestIdentity){
  const identity=expected??current,started=revision;
  const assertCurrent=()=>{
    if(current===null||(expected&&current!==undefined&&key(expected)!==key(current))||started!==revision){
      throw new Error('登录账号或企业已变化，请刷新页面后继续');
    }
  };
  assertCurrent();
  return {identity,assertCurrent};
}
