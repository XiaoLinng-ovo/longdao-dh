import { AsyncLocalStorage } from 'node:async_hooks';
import { HttpError } from './http.js';
import { query } from './postgres.js';

const execution = new AsyncLocalStorage<string>();
export const generationExecutionToken = () => execution.getStore() ?? null;
export function withGenerationExecution<T>(token: string, run: () => T): T {
  return execution.run(token, run);
}

export async function assertGenerationExecution(taskId: string, workspaceId: string) {
  const token = generationExecutionToken();
  if (!token) return;
  const owned = await query(
    "SELECT 1 FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND status='running' AND execution_token=$3",
    [taskId, workspaceId, token],
  );
  if (!owned?.rowCount) throw new HttpError(409, 'GENERATION_EXECUTION_REPLACED', '任务已停止或由其他执行进程接管');
}
