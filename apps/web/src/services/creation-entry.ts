export function creationEntryRequestKey(scope:string,entry:string,sourceIds:string[],recreationSessionId?:string){
  const storageKey='longdao.creation-entry.v1:'+JSON.stringify([scope,entry,sourceIds,recreationSessionId]);
  try{
    const saved=sessionStorage.getItem(storageKey);
    if(saved)return saved;
    const key=crypto.randomUUID();sessionStorage.setItem(storageKey,key);return key;
  }catch{return crypto.randomUUID();}
}
