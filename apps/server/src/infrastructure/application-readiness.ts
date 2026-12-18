import {query,isDatabaseConfigured} from './postgres.js';
import {getRedisClient,isRedisConfigured} from './redis.js';
import {getPlatformCapabilityConfig} from './ai-providers/platform-config.js';

export async function nativeSchemaReady() {
  if(!isDatabaseConfigured())return false;
  const row=(await query("SELECT to_regclass('commerce.original_shot_attempts') IS NOT NULL AND to_regclass('commerce.original_shot_retry_plans') IS NOT NULL AND to_regclass('commerce.generation_appeals') IS NOT NULL AND to_regclass('commerce.user_notifications') IS NOT NULL AND to_regclass('commerce.compute_usage_records') IS NOT NULL AND to_regclass('commerce.generation_anomalies') IS NOT NULL AND to_regclass('commerce.native_speech_reviews') IS NOT NULL AND to_regclass('commerce.fission_original_shots') IS NOT NULL AND to_regclass('commerce.platform_monitor_events') IS NOT NULL AND to_regclass('commerce.task_failure_logs') IS NOT NULL AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='commerce' AND table_name='generation_tasks' AND column_name='execution_heartbeat_at') AS ready"))?.rows[0];
  return row?.ready===true;
}

export type ReadinessChecks=Record<string,()=>Promise<string[]>>;
export async function assessReadiness(checks:ReadinessChecks,timeoutMs=6000,optionalChecks:readonly string[]=[]) {
  const results=await Promise.all(Object.entries(checks).map(async([name,check])=>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      const issues=await Promise.race([check(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('READINESS_TIMEOUT')),timeoutMs);})]);
      return {name,issues};
    }catch{return {name,issues:[name.toUpperCase()+'_UNAVAILABLE']};}
    finally{clearTimeout(timer);}
  }));
  const blockers=results.filter(result=>!optionalChecks.includes(result.name)).flatMap(result=>result.issues);
  const warnings=results.filter(result=>optionalChecks.includes(result.name)).flatMap(result=>result.issues);
  return {ready:blockers.length===0,blockers,warnings,checks:results.map(result=>({name:result.name,ready:result.issues.length===0,required:!optionalChecks.includes(result.name)}))};
}

export async function inspectApplicationReadiness(){
  return assessReadiness({
    schema:async()=>await nativeSchemaReady()?[]:['APPLICATION_SCHEMA_MISSING'],
    redis:async()=>isRedisConfigured()&&await getRedisClient().ping()==='PONG'?[]:['REDIS_NOT_CONFIGURED'],
    workers:async()=>{
      if(process.env.ENABLE_WORKERS!=='true')return ['GENERATION_WORKER_DISABLED'];
      const {getRegisteredWorkers}=await import('../workers/register.js');
      return getRegisteredWorkers().some(worker=>worker.name==='generation'&&worker.isRunning())?[]:['GENERATION_WORKER_NOT_RUNNING'];
    },
    videoArchive:async()=>{
      if(process.env.BUYIN_COLLECTOR_ENABLED?.trim().toLowerCase()!=='true')return [];
      if(process.env.ENABLE_VIDEO_DOWNLOADS==='false')return ['BUYIN_VIDEO_ARCHIVE_DISABLED'];
      const schema=await query(`SELECT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='commerce.video_materials'::regclass
        AND conname='video_material_asset_or_source_link' AND position('queued' in pg_get_constraintdef(oid))>0) AS ready`);
      if(!schema?.rows[0]?.ready)return ['BUYIN_VIDEO_ARCHIVE_SCHEMA_MISSING'];
      const {archiveWorkerState}=await import('../modules/buyin-video-archive.js');
      if(!archiveWorkerState.online)return ['BUYIN_VIDEO_ARCHIVE_WORKER_OFFLINE'];
      const {getObjectStorage}=await import('./storage.js');
      if(!getObjectStorage().isConfigured())return ['BUYIN_VIDEO_STORAGE_NOT_CONFIGURED'];
      const {verifyIngestEnvironment}=await import('./video-ingest.js');
      await verifyIngestEnvironment();
      const {verifyBuyinPythonMedia}=await import('./buyin-python-media.js');
      await verifyBuyinPythonMedia();
      return archiveWorkerState.state==='environment_error'?['BUYIN_VIDEO_ARCHIVE_ENVIRONMENT_ERROR']:[];
    },
    speech:async()=>{
      const config=await getPlatformCapabilityConfig('transcription');
      if(!config)return ['TRANSCRIPTION_NOT_CONFIGURED'];
      const base=new URL(config.baseUrl);
      // Metadata-only checks: never send readiness probes to a paid inference endpoint.
      if(!['127.0.0.1','localhost','[::1]'].includes(base.hostname))return ['LOCAL_SPEECH_GATEWAY_REQUIRED'];
      const headers={Authorization:'Bearer '+config.apiKey};
      const responses=await Promise.all(['/ready','/v1/models'].map(path=>fetch(new URL(path,base),{headers,signal:AbortSignal.timeout(4000)})));
      if(responses.some(response=>!response.ok))return ['SPEECH_GATEWAY_NOT_READY'];
      const [ready,models]=await Promise.all(responses.map(response=>response.json()));
      const issues:string[]=[];
      if(!ready.ready||!ready.transcription||!ready.ocr)issues.push('NATIVE_SPEECH_CAPABILITIES_MISSING');
      if(ready.recognition_policy!=='blind-beam8-word-evidence-v1')issues.push('SPEECH_GATEWAY_POLICY_STALE');
      if(process.env.SPEECH_GATEWAY_REVISION&&ready.revision!==process.env.SPEECH_GATEWAY_REVISION)issues.push('SPEECH_GATEWAY_REVISION_STALE');
      if(ready.transcription_model!==config.model||!models.data?.some((model:{id:string})=>model.id===config.model)||!models.data?.some((model:{id:string})=>model.id==='rapidocr-zh'))issues.push('SPEECH_MODEL_UNAVAILABLE');
      return issues;
    },
  },6000,['speech']);
}
