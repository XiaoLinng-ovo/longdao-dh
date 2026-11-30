import { query } from './postgres.js';
import { generationExecutionToken } from './generation-execution.js';
import { HttpError } from './http.js';
import { assertCurrentQualityDispatchAllowed } from './quality-resilience-dispatch.js';

/** Budget enrollment cannot silently bypass cash accounting through an unadapted worker provider. */
export async function assertNoUnadaptedFissionSpend(stage:'speech'|'reference-asr'|'reference-ocr'|'video'|'reference-lookup') {
  await assertCurrentQualityDispatchAllowed();
  const token=generationExecutionToken();
  if(!token)return;
  const linked=await query('SELECT 1 FROM generation_tasks t JOIN fission_spend_task_links l ON l.task_id=t.id AND l.workspace_id=t.workspace_id WHERE t.execution_token=$1 AND t.status=\'running\' LIMIT 1',[token]);
  if(linked?.rowCount)throw new HttpError(409,'FISSION_SPEND_STAGE_NOT_ADAPTED','已绑定金额预算，但 '+stage+' 尚未完成金额派发适配，未提交供应商；旧任务查询与下载不受影响');
}
