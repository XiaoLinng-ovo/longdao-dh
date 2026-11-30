import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { closeDatabase } from '../apps/server/src/infrastructure/postgres.js';

// A disposable database keeps append-only billing fixtures out of business data.
export async function billingTestDatabase(options: { throughMigration?: string } = {}) {
  const originalUrl = process.env.DATABASE_URL!;
  const name = `billing_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: originalUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  const url = new URL(originalUrl); url.pathname = `/${name}`;
  const database = new pg.Client({ connectionString: url.toString(), options: '-c search_path=commerce,public' });
  try {
    await database.connect();
    const directory = new URL('../apps/server/migrations/postgres/', import.meta.url);
    const files = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort();
    if (options.throughMigration && !files.includes(options.throughMigration)) throw new Error('Unknown test baseline migration');
    for (const file of files.filter(file => !options.throughMigration || file <= options.throughMigration)) {
      await database.query('BEGIN');
      await database.query(await readFile(new URL(file, directory), 'utf8'));
      await database.query('COMMIT');
    }
  } catch (error) {
    await database.end();
    await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
    throw error;
  }
  await database.end();
  process.env.DATABASE_URL = url.toString();
  return async () => {
    await closeDatabase();
    process.env.DATABASE_URL = originalUrl;
    await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  };
}
