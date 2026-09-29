import { resolve } from 'node:path';
import { loadLocalEnv } from './load-local-env.mjs';
import { importProductSelectionJson } from '../apps/server/src/modules/product-selection/importer.ts';
import { closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';

await loadLocalEnv(process.cwd());
const args = process.argv.slice(2);
const valueAfter = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const file = valueAfter('--file');
const workspaceId = valueAfter('--workspace') || process.env.PRODUCT_SELECTION_WORKSPACE_ID || '20000000-0000-0000-0000-000000000001';
const dryRun = args.includes('--dry-run');
if (!file) throw new Error('用法：npm run import:product-selection -- --file <json路径> [--workspace <workspaceId>] [--dry-run]');
try {
  const output = await importProductSelectionJson(resolve(file), workspaceId, { dryRun });
  const { plan, result } = output;
  console.log(JSON.stringify({
    dryRun,
    sourceFile: plan.sourceFile,
    workspaceId: plan.workspaceId,
    inputCount: plan.items.length,
    categoryCount: plan.categories.length,
    categories: plan.categories,
    duplicateExternalIds: plan.duplicateExternalIds,
    importedCount: result?.items.length,
    failureCount: result?.failures.length,
    status: result?.status,
    missingFieldCounts: plan.missingFieldCounts,
  }, null, 2));
  if (result?.failures.length) process.exitCode = 2;
} finally {
  await closeDatabase();
}
