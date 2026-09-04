import type { D1Database } from '@cloudflare/workers-types';

/**
 * Historical local D1 binding used by the current authentication Demo/API
 * regression path. Formal business persistence is being prepared separately
 * behind the MySQL adapter boundary in this phase.
 */
export type DatabaseBindings = {
  DB?: D1Database;
};

export type DatabaseHealth = 'connected' | 'unavailable';

/**
 * Runs the smallest possible query to verify that a D1 binding is usable.
 * Errors are intentionally reduced to an unavailable status for health responses.
 */
export async function checkDatabase(database: D1Database | undefined): Promise<DatabaseHealth> {
  if (!database) {
    return 'unavailable';
  }

  try {
    const result = await database.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    return result?.ok === 1 ? 'connected' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export {
  createMySqlAdapter,
  DatabaseTransportNotConfiguredError,
} from './adapter';
export type {
  DatabaseAdapter,
  DatabaseHealth as MySqlDatabaseHealth,
  MySqlTransport,
  QueryResult,
  SqlRequest,
  SqlValue,
} from './adapter';
export { readMySqlConfig } from './config';
export type { MySqlConfig, MySqlConfigResult, MySqlEnvironment } from './config';
export { createMySqlRuntime } from './runtime';
export type { MySqlRuntime } from './runtime';
