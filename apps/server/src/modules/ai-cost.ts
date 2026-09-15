import type { FastifyInstance } from 'fastify';
import { query } from '../infrastructure/postgres.js';
import { workspaceUser } from '../infrastructure/http.js';
import { ok } from '../types.js';

type CostRow = {
  provider: string | null;
  model: string | null;
  prompt_version: string | null;
  tasks: string;
  succeeded: string;
  failed: string;
  cost: string;
};

export function asNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}


export interface AiCostItem {
  provider: string;
  model: string;
  promptVersion: string | null;
  tasks: number;
  succeeded: number;
  failed: number;
  costAmount: number;
  costCurrency: string;
}

export function summarizeAiCost(items: AiCostItem[]) {
  return {
    totalTasks: items.reduce((sum, item) => sum + item.tasks, 0),
    totalSucceeded: items.reduce((sum, item) => sum + item.succeeded, 0),
    totalFailed: items.reduce((sum, item) => sum + item.failed, 0),
    totalCostAmount: items.reduce((sum, item) => sum + item.costAmount, 0),
    currency: 'CNY',
  };
}

export async function registerAiCostRoutes(app: FastifyInstance) {
  app.get('/api/v1/analytics/ai-cost', async (request) => {
    const user = await workspaceUser(request);
    const result = await query<CostRow>(
      `SELECT coalesce(provider,'(default)') AS provider,
              coalesce(model,'(default)') AS model,
              coalesce(prompt_version,'') AS prompt_version,
              count(*)::text AS tasks,
              count(*) FILTER (WHERE status='succeeded')::text AS succeeded,
              count(*) FILTER (WHERE status='failed')::text AS failed,
              coalesce(sum(cost_amount),0)::text AS cost
         FROM generation_tasks
        WHERE workspace_id=$1
        GROUP BY provider, model, prompt_version
        ORDER BY cost DESC, tasks DESC`,
      [user.workspaceId],
    );
    const items: AiCostItem[] = (result?.rows ?? []).map((row) => ({
      provider: row.provider ?? '(default)',
      model: row.model ?? '(default)',
      promptVersion: row.prompt_version || null,
      tasks: asNumber(row.tasks),
      succeeded: asNumber(row.succeeded),
      failed: asNumber(row.failed),
      costAmount: asNumber(row.cost),
      costCurrency: 'CNY',
    }));
    const summary = summarizeAiCost(items);
    return ok(request, {
      workspaceId: user.workspaceId,
      generatedAt: new Date().toISOString(),
      summary,
      items,
    });
  });
}
