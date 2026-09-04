import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Loads a local .env file for developer-only Node.js tools.
 * Existing process environment variables always take precedence.
 * Values are used in memory only and are never logged.
 */
export async function loadLocalEnv(root = process.cwd()) {
  const filePath = join(root, '.env');
  try {
    await access(filePath);
  } catch {
    return;
  }

  const source = await readFile(filePath, 'utf8');
  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u);
    if (!match) continue;

    const [, name, rawValue] = match;
    if (process.env[name] !== undefined) continue;

    let value = rawValue.trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    process.env[name] = value;
  }
}