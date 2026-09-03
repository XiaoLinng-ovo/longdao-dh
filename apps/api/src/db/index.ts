import type { D1Database } from '@cloudflare/workers-types';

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
