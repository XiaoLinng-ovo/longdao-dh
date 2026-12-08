import { loadDatabaseBootstrap } from '../infrastructure/load-env.js';
import { fileURLToPath } from 'node:url';
import { getPool, closeDatabase } from '../infrastructure/postgres.js';
import { applyDatabaseMigrations } from './apply.js';

await loadDatabaseBootstrap();

const migrationsDirectory = fileURLToPath(new URL('../../migrations/postgres', import.meta.url));

async function run() {
  const pool=getPool();if(!pool)throw new Error('DATABASE_URL is required');
  await applyDatabaseMigrations(pool,migrationsDirectory,name=>console.log('Applied '+name));
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(closeDatabase);
