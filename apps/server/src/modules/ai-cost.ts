import type { FastifyInstance } from 'fastify';
import { platformUser, HttpError } from '../infrastructure/http.js';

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
    await platformUser(request);
    throw new HttpError(410, 'AI_COST_REPORT_RETIRED', '未经核实的成本统计已下线，请以可核验的服务商账单为准');
  });
}
