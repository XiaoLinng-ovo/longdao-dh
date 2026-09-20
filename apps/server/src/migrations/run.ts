import { loadRootEnv } from '../infrastructure/load-env.js';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { query, withTransaction, closeDatabase } from '../infrastructure/postgres.js';

loadRootEnv();

const migrationsDirectory = fileURLToPath(new URL('../../migrations/postgres', import.meta.url));

async function run() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  await query('CREATE SCHEMA IF NOT EXISTS commerce');
  await query(`CREATE TABLE IF NOT EXISTS commerce.schema_migrations (
    version text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const files = (await readdir(migrationsDirectory)).filter((file) => file.endsWith('.sql')).sort();
  for (const file of files) {
    const existing = await query<{ version: string }>('SELECT version FROM commerce.schema_migrations WHERE version = $1', [file]);
    if (existing?.rowCount) continue;
    const sql = await readFile(join(migrationsDirectory, file), 'utf8');
    await withTransaction(async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO commerce.schema_migrations(version) VALUES ($1)', [file]);
    });
    console.log(`Applied ${file}`);
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(closeDatabase);
