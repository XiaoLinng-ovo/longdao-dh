export type MySqlEnvironment = Record<string, unknown>;

export type MySqlConfig = {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
};

export type MySqlConfigResult =
  | { configured: true; config: MySqlConfig }
  | { configured: false; missing: string[]; invalid: string[] };

function readString(environment: MySqlEnvironment, name: string): string {
  const value = environment[name];
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Reads MySQL configuration without logging or serializing the password.
 * Passwords remain an environment concern and are never given a default.
 */
export function readMySqlConfig(environment: MySqlEnvironment): MySqlConfigResult {
  const host = readString(environment, 'DB_HOST');
  const user = readString(environment, 'DB_USER');
  const password = readString(environment, 'DB_PASSWORD');
  const database = readString(environment, 'DB_NAME') || 'smart_commerce';
  const portValue = readString(environment, 'DB_PORT') || '3306';
  const port = Number(portValue);
  const missing = [
    ['DB_HOST', host],
    ['DB_USER', user],
    ['DB_PASSWORD', password],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);
  const invalid = Number.isInteger(port) && port > 0 && port <= 65535 ? [] : ['DB_PORT'];

  if (missing.length > 0 || invalid.length > 0) {
    return { configured: false, missing, invalid };
  }

  return { configured: true, config: { host, port, database, user, password } };
}
