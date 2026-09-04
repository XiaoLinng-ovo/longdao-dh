import { createRequire } from 'node:module';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadLocalEnv } from './load-local-env.mjs';

await loadLocalEnv();

const require = createRequire(import.meta.url);
const root = process.cwd();
const migrationDirectory = join(root, 'apps', 'api', 'migrations', 'mysql');
const host = (process.env.DB_HOST ?? '').trim();
const user = (process.env.DB_USER ?? '').trim();
const password = process.env.DB_PASSWORD ?? '';
const database = (process.env.DB_NAME ?? 'smart_commerce').trim() || 'smart_commerce';
const portValue = (process.env.DB_PORT ?? '3306').trim() || '3306';
const port = Number(portValue);
const missing = [
  ['DB_HOST', host],
  ['DB_USER', user],
  ['DB_PASSWORD', password],
].filter(([, value]) => !value).map(([name]) => name);
const invalid = Number.isInteger(port) && port > 0 && port <= 65535 ? [] : ['DB_PORT'];

if (missing.length || invalid.length) {
  console.error('MySQL migration: NOT CONFIGURED; no migration was run.');
  if (missing.length) console.error(`Missing environment variables: ${missing.join(', ')}`);
  if (invalid.length) console.error('DB_PORT must be an integer between 1 and 65535.');
  process.exit(2);
}

let mysql;
try {
  mysql = require('mysql2/promise');
} catch {
  console.error('MySQL migration: NOT RUN; optional mysql2 driver is not installed.');
  console.error('No connection was attempted and no credentials were printed.');
  process.exit(2);
}

const files = (await readdir(migrationDirectory))
  .filter((file) => /^\d+_[^/]+\.sql$/i.test(file))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
if (!files.length) throw new Error('No MySQL migration files were found.');

let connection;
try {
  connection = await mysql.createConnection({
    host,
    port,
    user,
    password,
    database,
    multipleStatements: true,
    connectTimeout: 10_000,
  });
  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(64) NOT NULL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  const [appliedRows] = await connection.query('SELECT version FROM schema_migrations');
  const applied = new Set(appliedRows.map((row) => row.version));
  let count = 0;

  for (const file of files) {
    const version = file.split('_', 1)[0];
    if (applied.has(version)) continue;
    const sql = await readFile(join(migrationDirectory, file), 'utf8');
    await connection.beginTransaction();
    try {
      await connection.query(sql);
      await connection.query('INSERT INTO schema_migrations (version, name) VALUES (?, ?)', [version, file]);
      await connection.commit();
      console.log(`Applied MySQL migration ${file}`);
      count += 1;
    } catch (error) {
      try { await connection.rollback(); } catch {}
      throw error;
    }
  }

  console.log(count ? `MySQL migration complete: ${count} migration(s) applied.` : 'MySQL migration complete: database already up to date.');
} catch (error) {
  console.error(`MySQL migration failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
} finally {
  try { await connection?.end(); } catch {}
}