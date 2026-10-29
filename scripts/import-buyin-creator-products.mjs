import { resolve } from 'node:path';
import { loadLocalEnv } from './load-local-env.mjs';
import { importCreatorCollection } from '../apps/server/src/modules/product-selection/creator-importer.ts';
import { closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';
await loadLocalEnv();
const args = process.argv.slice(2);
const after = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const file = after('--file');
const workspace = after('--workspace');
if (!file || !workspace) throw new Error('用法：node --import tsx scripts/import-buyin-creator-products.mjs --file <JSON> --workspace <ID> [--replace] [--dry-run]；默认追加并按商品ID更新。');
try {
  const result = await importCreatorCollection(resolve(file), workspace, {
    replace: args.includes('--replace'), dryRun: args.includes('--dry-run'),
    backupDirectory: resolve(after('--backup-dir') || 'incoming/buyin-creator/backups'),
  });
  const { productIds, ...summary } = result;
  console.log(JSON.stringify(summary, null, 2));
} finally { await closeDatabase(); }
