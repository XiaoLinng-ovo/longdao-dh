import { resolve } from 'node:path';
import { loadLocalEnv } from './load-local-env.mjs';
import { importBuyinCsv } from '../apps/server/src/modules/product-selection/csv-importer.ts';
import { closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';
import { csvPeriod } from '../apps/server/src/modules/product-selection/csv-periods.ts';

await loadLocalEnv();
const args = process.argv.slice(2);
const after = (key) => { const index = args.indexOf(key); return index < 0 ? undefined : args[index + 1]; };
if (!after('--products') || !after('--videos') || !after('--workspace')) throw new Error('Required: --products <CSV> --videos <CSV> --workspace <UUID> --period <近7天|近30天> [--dry-run] [--replace]');
try {
  console.log(JSON.stringify(await importBuyinCsv({
    productsFile: resolve(after('--products')), videosFile: resolve(after('--videos')),
    workspaceId: after('--workspace'), backupDirectory: resolve(after('--backup-dir') || 'incoming/buyin-csv/backups'),
    dataPeriod: csvPeriod(after('--period')), dryRun: args.includes('--dry-run'), replace: args.includes('--replace'),
  }), null, 2));
} finally { await closeDatabase(); }
