import type { DatabaseAdapter } from './adapter';
import { createMySqlAdapter } from './adapter';
import { readMySqlConfig, type MySqlEnvironment } from './config';

export type MySqlRuntime =
  | { configured: true; adapter: DatabaseAdapter }
  | { configured: false; adapter: null; missing: string[]; invalid: string[] };

/**
 * Builds the formal MySQL runtime descriptor without opening a connection.
 * The current Workers target still needs an approved HTTP-compatible transport
 * before the adapter can execute MySQL queries.
 */
export function createMySqlRuntime(environment: MySqlEnvironment): MySqlRuntime {
  const result = readMySqlConfig(environment);
  if (!result.configured) {
    return { configured: false, adapter: null, missing: result.missing, invalid: result.invalid };
  }

  return { configured: true, adapter: createMySqlAdapter(result.config) };
}
