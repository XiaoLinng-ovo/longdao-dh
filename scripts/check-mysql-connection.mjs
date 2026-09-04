import { createRequire } from 'node:module';
import { loadLocalEnv } from './load-local-env.mjs';

await loadLocalEnv();

const require = createRequire(import.meta.url);
const root = process.cwd();
const env = process.env;
const host = (env.DB_HOST ?? '').trim();
const user = (env.DB_USER ?? '').trim();
const password = env.DB_PASSWORD ?? '';
const database = (env.DB_NAME ?? 'smart_commerce').trim() || 'smart_commerce';
const portValue = (env.DB_PORT ?? '3306').trim() || '3306';
const port = Number(portValue);
const missing = [
  ['DB_HOST', host],
  ['DB_USER', user],
  ['DB_PASSWORD', password],
].filter(([, value]) => !value).map(([name]) => name);
const invalid = Number.isInteger(port) && port > 0 && port <= 65535 ? [] : ['DB_PORT'];

if (missing.length || invalid.length) {
  console.log('MySQL integration check: NOT CONFIGURED (safe skip)');
  if (missing.length) console.log(`Missing environment variables: ${missing.join(', ')}`);
  if (invalid.length) console.log('DB_PORT must be an integer between 1 and 65535.');
  console.log(`Target database name: ${database}`);
  process.exit(0);
}

let mysql;
try {
  mysql = require('mysql2/promise');
} catch {
  console.error('MySQL integration check: NOT RUN');
  console.error('DB_* values are present, but the optional mysql2 driver is not installed.');
  console.error('No connection was attempted and no credentials were printed.');
  process.exit(2);
}

let connection;
try {
  connection = await mysql.createConnection({
    host,
    port,
    user,
    password,
    database,
    multipleStatements: false,
    connectTimeout: 10_000,
  });
  const [rows] = await connection.query('SELECT 1 AS ok, DATABASE() AS database_name, VERSION() AS version');
  const row = rows[0];
  if (!row || Number(row.ok) !== 1 || row.database_name !== database) {
    throw new Error('Connected database identity did not match DB_NAME.');
  }
  console.log('MySQL integration check: SUCCESS');
  console.log('SELECT 1: PASSED');
  console.log(`Database: ${row.database_name}`);
  console.log(`Server version: ${String(row.version).split(' ')[0]}`);

  await connection.beginTransaction();
  const tableName = `__longdao_mysql_check_${crypto.randomUUID().replaceAll('-', '')}`;
  await connection.query(`CREATE TEMPORARY TABLE \`${tableName}\` (id INT NOT NULL PRIMARY KEY, value VARCHAR(32) NOT NULL)`);
  await connection.query(`INSERT INTO \`${tableName}\` (id, value) VALUES (1, 'rollback-check')`);
  await connection.rollback();
  console.log('Transaction rollback check: PASSED (temporary test object; no persistent data changed)');
} catch (error) {
  try { await connection?.rollback(); } catch {}
  console.error(`MySQL integration check: FAILED (${error instanceof Error ? error.message : 'unknown error'})`);
  process.exitCode = 1;
} finally {
  try { await connection?.end(); } catch {}
}