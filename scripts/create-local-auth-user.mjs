import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes, webcrypto } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const password = process.env.LOCAL_AUTH_PASSWORD;
if (!password) {
  console.error('LOCAL_AUTH_PASSWORD is required. This script never chooses or stores a default password.');
  process.exit(1);
}

const wrangler = join(process.cwd(), 'node_modules', 'wrangler', 'bin', 'wrangler.js');
function runWrangler(args, options = {}) {
  return execFileSync(process.execPath, [wrangler, '--config', 'apps/api/wrangler.toml', ...args], options);
}

const encoder = new TextEncoder();
const iterations = 120_000;
const salt = randomBytes(16);
const key = await webcrypto.subtle.importKey('raw', encoder.encode(password), { name: 'PBKDF2' }, false, ['deriveBits']);
const bits = await webcrypto.subtle.deriveBits(
  { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
  key,
  256,
);
const hash = [
  'pbkdf2-sha256',
  iterations,
  salt.toString('base64'),
  Buffer.from(bits).toString('base64'),
].join('$');

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

const sql = `
BEGIN TRANSACTION;
INSERT OR IGNORE INTO organizations (id, name, status)
VALUES ('org_demo', '演示组织', 'active');
INSERT INTO users (
  id, organization_id, username, email, password_hash, display_name, status
) VALUES (
  'user_dev_admin', 'org_demo', 'dev_admin', NULL, ${sqlString(hash)}, '开发管理员', 'active'
)
ON CONFLICT(id) DO UPDATE SET
  organization_id = excluded.organization_id,
  username = excluded.username,
  email = excluded.email,
  password_hash = excluded.password_hash,
  display_name = excluded.display_name,
  status = excluded.status,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
INSERT OR IGNORE INTO user_roles (user_id, role_id, organization_id)
VALUES ('user_dev_admin', 'role_platform_admin', 'org_demo');
COMMIT;
`;

const tempDir = mkdtempSync(join(tmpdir(), 'longdao-auth-'));
const sqlFile = join(tempDir, 'create-user.sql');
writeFileSync(sqlFile, sql, 'utf8');
try {
  runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--file', sqlFile, '--yes'], {
    cwd: process.cwd(),
    stdio: 'inherit',
  });
  console.log('Created local authentication user: dev_admin (password supplied through LOCAL_AUTH_PASSWORD).');
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
