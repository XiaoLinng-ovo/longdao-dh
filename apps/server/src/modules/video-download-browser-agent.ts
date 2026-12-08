import { spawn, type ChildProcess } from 'node:child_process';
import { projectPath } from '../infrastructure/project-root.js';
import { query } from '../infrastructure/postgres.js';

const projectRoot=projectPath();
const activeAgents=new Map<string,ChildProcess>();

function startAgent(workspaceId:string,args:string[]){
 const existing=activeAgents.get(workspaceId);
 if(existing&&existing.exitCode===null)return false;
 const child=spawn(process.execPath,['--import','./scripts/register-runtime-config.mjs','--import','tsx','scripts/video-download-agent.mts','--workspace',workspaceId,...args],{
  cwd:projectRoot,windowsHide:true,stdio:'ignore',
 });
 activeAgents.set(workspaceId,child);
 child.once('exit',()=>{if(activeAgents.get(workspaceId)===child)activeAgents.delete(workspaceId);});
 child.once('error',()=>{if(activeAgents.get(workspaceId)===child)activeAgents.delete(workspaceId);});
 return true;
}

export function startBrowserLoginAgent(workspaceId:string){
 return startAgent(workspaceId,['--launch','--wait-for-login']);
}

async function browserEndpointIsReady(){
 const endpoint=process.env.DOWNLOAD_BROWSER_CDP_URL??'http://127.0.0.1:9223';
 try{
  const url=new URL('/json/version',endpoint);
  if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname))return false;
  const response=await fetch(url,{signal:AbortSignal.timeout(1500)});
  return response.ok;
 }catch{return false;}
}

/** Start a drain worker after collection queues browser jobs. */
export async function startBrowserDownloadAgent(workspaceId:string,options:{ignoreHeartbeat?:boolean}={}){
 const existing=activeAgents.get(workspaceId);
 if(existing&&existing.exitCode===null)return false;
 if(!options.ignoreHeartbeat){
  try{
   const active=await query<{id:string}>(`SELECT workspace_id AS id FROM video_download_agents
     WHERE workspace_id=$1 AND state<>'offline' AND heartbeat_at>now()-interval '30 seconds'`,[workspaceId]);
   if(active?.rowCount)return false;
  }catch{
   // Queueing must not fail if the heartbeat table is temporarily unavailable.
  }
 }
 const canAttach=await browserEndpointIsReady();
 return startAgent(workspaceId,canAttach?['--drain']:['--launch','--drain']);
}
