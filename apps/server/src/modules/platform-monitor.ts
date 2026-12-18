import type { FastifyInstance } from 'fastify';
import { HttpError, pageProperties, pageResult, platformUser } from '../infrastructure/http.js';
import { query } from '../infrastructure/postgres.js';
import { monitorCategories, monitorDetails, monitorSuggestion, type MonitorCategory } from '../infrastructure/platform-monitor.js';
import { ok } from '../types.js';

type Filters = { page?: number; pageSize?: number; category?: MonitorCategory; module?: string; severity?: string; code?: string;
  taskId?: string; videoId?: string; requestId?: string; sessionId?: string; from?: string; to?: string };
const text = {type:'string',minLength:1,maxLength:128};
const source = `SELECT id,occurred_at,category,module,severity,code,stage,task_id,video_id,request_id,session_id,message,suggestion,details
  FROM platform_monitor_events
  UNION ALL
  SELECT id,occurred_at,'business',source,'error',error_code,COALESCE(details->>'stage','task-failure'),task_id,
    details->>'videoId',details->>'requestId',NULL,error_code,'',details
  FROM task_failure_logs`;

export async function registerPlatformMonitorRoutes(app: FastifyInstance) {
  app.get<{Querystring:Filters}>('/api/v1/platform/error-monitor', {schema:{querystring:{type:'object',additionalProperties:false,properties:{
    ...pageProperties,category:{type:'string',enum:[...monitorCategories]}, severity:{type:'string',enum:['info','warning','error']},
    module:text,code:text,taskId:text,videoId:text,requestId:text,sessionId:text,
    from:{type:'string',format:'date-time'},to:{type:'string',format:'date-time'},
  }}}}, async(request,reply)=>{
    await platformUser(request);
    reply.header('Cache-Control','private, no-store');
    const f=request.query;
    const page=f.page??1, pageSize=f.pageSize??20;
    const to=f.to??new Date().toISOString(), from=f.from??new Date(Date.parse(to)-24*60*60_000).toISOString();
    if (Date.parse(from)>Date.parse(to)) throw new HttpError(400,'MONITOR_INVALID_TIME_RANGE','开始时间不能晚于结束时间');
    const values:unknown[]=[from,to];
    const clauses=['occurred_at >= $1::timestamptz','occurred_at <= $2::timestamptz'];
    for(const [key,column] of Object.entries({category:'category',module:'module',severity:'severity',code:'code',taskId:'task_id',videoId:'video_id',requestId:'request_id',sessionId:'session_id'})) {
      const value=f[key as keyof Filters];
      if(value!==undefined){ values.push(value); clauses.push(`${column}=$${values.length}`); }
    }
    const where=`FROM (${source}) events WHERE ${clauses.join(' AND ')}`;
    const [count,rows]=await Promise.all([
      query<{count:string}>(`SELECT count(*)::text AS count ${where}`,values),
      query(`SELECT id,occurred_at AS "occurredAt",category,module,severity,code,stage,task_id AS "taskId",video_id AS "videoId",request_id AS "requestId",session_id AS "sessionId",message,suggestion,details
        ${where} ORDER BY occurred_at DESC,id DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,[...values,pageSize,(page-1)*pageSize]),
    ]);
    if(!rows||!count) throw new HttpError(503,'MONITOR_UNAVAILABLE','日志数据库不可用');
    const items=rows.rows.map(row=>({...row,details:monitorDetails(row.details),suggestion:row.suggestion || (row.severity!=='info'?monitorSuggestion(row.module,row.code,row.category):'')}));
    return ok(request,pageResult(items,Number(count.rows[0]?.count??0),page,pageSize));
  });
}
