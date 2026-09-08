import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { loadLocalEnv } from './load-local-env.mjs';

await loadLocalEnv();

const host = (process.env.DB_HOST ?? '').trim();
const port = Number((process.env.DB_PORT ?? '3306').trim() || '3306');
const database = (process.env.DB_NAME ?? 'smart_commerce').trim() || 'smart_commerce';
const user = (process.env.DB_USER ?? '').trim();
const password = process.env.DB_PASSWORD ?? '';
const localHosts = new Set(['localhost', '127.0.0.1', '::1']);

if (!localHosts.has(host) || port !== 3306 || database !== 'smart_commerce') {
  console.error('MySQL organization model verification: REFUSED (target must be localhost:3306/smart_commerce).');
  process.exit(2);
}
if (!user || !password) {
  console.error('MySQL organization model verification: NOT CONFIGURED (DB_USER/DB_PASSWORD missing).');
  process.exit(2);
}

const require = createRequire(import.meta.url);
let mysql;
try {
  mysql = require('mysql2/promise');
} catch {
  console.error('MySQL organization model verification: NOT RUN (mysql2 is not installed).');
  process.exit(2);
}

const expectedTables = [
  'groups',
  'companies',
  'group_companies',
  'user_company_memberships',
  'user_group_memberships',
  'projects',
  'roles',
  'membership_roles',
  'group_membership_roles',
  'sessions',
];
const expectedColumns = {
  groups: ['id', 'code', 'name', 'status', 'created_at', 'updated_at'],
  companies: ['id', 'code', 'name', 'status', 'project_isolation_enabled', 'created_at', 'updated_at'],
  group_companies: ['group_id', 'company_id', 'created_at'],
  user_company_memberships: ['id', 'user_id', 'company_id', 'status', 'invited_at', 'joined_at', 'left_at', 'created_at', 'updated_at'],
  user_group_memberships: ['id', 'user_id', 'group_id', 'status', 'created_at', 'updated_at'],
  projects: ['id', 'company_id', 'code', 'name', 'status', 'created_at', 'updated_at'],
  roles: ['id', 'code', 'name', 'scope', 'status', 'is_system', 'group_id', 'company_id', 'project_id', 'created_at'],
  membership_roles: ['membership_id', 'role_id', 'project_id', 'created_at'],
  group_membership_roles: ['group_membership_id', 'role_id', 'created_at'],
  sessions: ['id', 'user_id', 'organization_id', 'session_hash', 'expires_at', 'revoked_at', 'created_at', 'last_seen_at', 'active_workspace_type', 'active_group_id', 'active_company_id', 'active_membership_id', 'active_project_id'],
};

const tableList = (values) => values.map(() => '?').join(', ');
const fail = (message) => { throw new Error(message); };
const assert = (condition, message) => { if (!condition) fail(message); };
const expectedError = async (label, action) => {
  try {
    await action();
  } catch {
    return;
  }
  fail(`${label} unexpectedly succeeded`);
};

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

  const [identityRows] = await connection.query('SELECT DATABASE() AS database_name, VERSION() AS version, @@FOREIGN_KEY_CHECKS AS foreign_key_checks');
  const identity = identityRows[0];
  assert(identity?.database_name === 'smart_commerce', 'connected database is not smart_commerce');
  assert(Number(identity?.foreign_key_checks) === 1, 'FOREIGN_KEY_CHECKS is not enabled');

  const [tableRows] = await connection.query(
    `SELECT TABLE_NAME, ENGINE, TABLE_COLLATION
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${tableList(expectedTables)})`,
    expectedTables,
  );
  const tableMap = new Map(tableRows.map((row) => [row.TABLE_NAME, row]));
  for (const table of expectedTables) {
    const metadata = tableMap.get(table);
    assert(metadata, `missing table: ${table}`);
    assert(metadata.ENGINE === 'InnoDB', `${table} is not InnoDB`);
    assert(String(metadata.TABLE_COLLATION).toLowerCase() === 'utf8mb4_unicode_ci', `${table} collation is not utf8mb4_unicode_ci`);
  }

  const [columnRows] = await connection.query(
    `SELECT TABLE_NAME, COLUMN_NAME
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${tableList(expectedTables)})`,
    expectedTables,
  );
  const columnsByTable = new Map();
  for (const row of columnRows) {
    if (!columnsByTable.has(row.TABLE_NAME)) columnsByTable.set(row.TABLE_NAME, new Set());
    columnsByTable.get(row.TABLE_NAME).add(row.COLUMN_NAME);
  }
  for (const [table, columns] of Object.entries(expectedColumns)) {
    for (const column of columns) assert(columnsByTable.get(table)?.has(column), `missing column: ${table}.${column}`);
  }

  const [indexRows] = await connection.query(
    `SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${tableList(expectedTables)})
     ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
    expectedTables,
  );
  const hasIndex = (table, indexName) => indexRows.some((row) => row.TABLE_NAME === table && row.INDEX_NAME === indexName);
  for (const [table, indexName] of [
    ['groups', 'uq_groups_code'],
    ['companies', 'uq_companies_code'],
    ['group_companies', 'uq_group_companies_company_id'],
    ['user_company_memberships', 'uq_user_company_memberships_user_company'],
    ['user_group_memberships', 'uq_user_group_memberships_user_group'],
    ['projects', 'uq_projects_company_code'],
    ['membership_roles', 'PRIMARY'],
    ['group_membership_roles', 'PRIMARY'],
    ['sessions', 'uq_sessions_hash'],
  ]) assert(hasIndex(table, indexName), `missing key: ${table}.${indexName}`);

  const [foreignKeyRows] = await connection.query(
    `SELECT TABLE_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_NAME
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN (${tableList(expectedTables)})
       AND REFERENCED_TABLE_NAME IS NOT NULL`,
    expectedTables,
  );
  const foreignKeyNames = new Set(foreignKeyRows.map((row) => `${row.TABLE_NAME}.${row.CONSTRAINT_NAME}`));
  for (const key of [
    'group_companies.fk_group_companies_group',
    'group_companies.fk_group_companies_company',
    'user_company_memberships.fk_user_company_memberships_user',
    'user_company_memberships.fk_user_company_memberships_company',
    'user_group_memberships.fk_user_group_memberships_user',
    'user_group_memberships.fk_user_group_memberships_group',
    'projects.fk_projects_company',
    'membership_roles.fk_membership_roles_membership',
    'membership_roles.fk_membership_roles_role',
    'membership_roles.fk_membership_roles_project',
    'group_membership_roles.fk_group_membership_roles_membership',
    'group_membership_roles.fk_group_membership_roles_role',
    'sessions.fk_sessions_user',
    'sessions.fk_sessions_organization',
    'sessions.fk_sessions_active_group',
    'sessions.fk_sessions_active_company',
    'sessions.fk_sessions_active_membership',
    'sessions.fk_sessions_active_project',
  ]) assert(foreignKeyNames.has(key), `missing foreign key: ${key}`);

  const countTables = [...expectedTables, 'organizations', 'users', 'schema_migrations'];
  const countRows = async () => {
    const result = {};
    for (const table of countTables) {
      const [rows] = await connection.query(`SELECT COUNT(*) AS count FROM \`${table}\``);
      result[table] = Number(rows[0].count);
    }
    return result;
  };
  const beforeCounts = await countRows();

  const prefix = `p105b_${randomUUID().replaceAll('-', '').slice(0, 18)}`;
  const ids = {
    org: `${prefix}_org`,
    user: `${prefix}_user`,
    group: `${prefix}_group`,
    group2: `${prefix}_group2`,
    companyA: `${prefix}_company_a`,
    companyB: `${prefix}_company_b`,
    companyC: `${prefix}_company_c`,
    membershipA: `${prefix}_membership_a`,
    membershipB: `${prefix}_membership_b`,
    groupMembership: `${prefix}_group_membership`,
    projectA: `${prefix}_project_a`,
    projectB: `${prefix}_project_b`,
    roleCompanyA: `${prefix}_role_company_a`,
    roleCompanyB: `${prefix}_role_company_b`,
    roleGroup: `${prefix}_role_group`,
    roleProjectA: `${prefix}_role_project_a`,
    roleDisabled: `${prefix}_role_disabled`,
    session: `${prefix}_session`,
    invalidSession: `${prefix}_invalid_session`,
  };
  const code = (suffix) => `${prefix}_${suffix}`;
  const sessionHash = randomBytes(32).toString('base64url');

  await connection.beginTransaction();
  try {
    await connection.query('INSERT INTO organizations (id, name, status) VALUES (?, ?, ?)', [ids.org, 'Phase 1-05B test organization', 'active']);
    await connection.query(
      'INSERT INTO users (id, organization_id, username, email, password_hash, display_name, status) VALUES (?, ?, ?, NULL, ?, ?, ?)',
      [ids.user, ids.org, code('user'), 'not-a-real-password-hash', 'Phase 1-05B test user', 'active'],
    );
    await connection.query('INSERT INTO `groups` (id, code, name, status) VALUES (?, ?, ?, ?), (?, ?, ?, ?)', [ids.group, code('group_x'), 'Phase 1-05B Group X', 'active', ids.group2, code('group_y'), 'Phase 1-05B Group Y', 'active']);
    await connection.query('INSERT INTO companies (id, code, name, status) VALUES (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?)', [ids.companyA, code('company_a'), 'Phase 1-05B Company A', 'active', ids.companyB, code('company_b'), 'Phase 1-05B Company B', 'active', ids.companyC, code('company_c'), 'Phase 1-05B Company C', 'active']);
    await expectedError('company code uniqueness', () => connection.query('INSERT INTO companies (id, code, name, status) VALUES (?, ?, ?, ?)', [`${ids.companyC}_duplicate`, code('company_a'), 'duplicate', 'active']));
    await connection.query('INSERT INTO group_companies (group_id, company_id) VALUES (?, ?), (?, ?)', [ids.group, ids.companyA, ids.group, ids.companyB]);
    await expectedError('one-group-per-company uniqueness', () => connection.query('INSERT INTO group_companies (group_id, company_id) VALUES (?, ?)', [ids.group2, ids.companyA]));
    await connection.query('INSERT INTO user_company_memberships (id, user_id, company_id, status) VALUES (?, ?, ?, ?), (?, ?, ?, ?)', [ids.membershipA, ids.user, ids.companyA, 'active', ids.membershipB, ids.user, ids.companyB, 'active']);
    await expectedError('user/company membership uniqueness', () => connection.query('INSERT INTO user_company_memberships (id, user_id, company_id, status) VALUES (?, ?, ?, ?)', [`${ids.membershipA}_duplicate`, ids.user, ids.companyA, 'active']));
    await connection.query('INSERT INTO user_group_memberships (id, user_id, group_id, status) VALUES (?, ?, ?, ?)', [ids.groupMembership, ids.user, ids.group, 'active']);
    await connection.query('INSERT INTO projects (id, company_id, code, name, status) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)', [ids.projectA, ids.companyA, code('project_1'), 'Project A', 'active', ids.projectB, ids.companyB, code('project_1'), 'Project B', 'active']);
    await expectedError('project code uniqueness within company', () => connection.query('INSERT INTO projects (id, company_id, code, name, status) VALUES (?, ?, ?, ?, ?)', [`${ids.projectA}_duplicate`, ids.companyA, code('project_1'), 'duplicate', 'active']));
    await expectedError('invalid membership status', () => connection.query('INSERT INTO user_company_memberships (id, user_id, company_id, status) VALUES (?, ?, ?, ?)', [`${ids.membershipA}_invalid`, ids.user, ids.companyC, 'invalid']));
    await connection.query('INSERT INTO roles (id, code, name, scope, status, group_id, company_id, project_id) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL), (?, ?, ?, ?, ?, NULL, ?, NULL), (?, ?, ?, ?, ?, ?, NULL, NULL), (?, ?, ?, ?, ?, NULL, ?, ?), (?, ?, ?, ?, ?, NULL, ?, NULL)', [ids.roleCompanyA, code('role_company_a'), 'Company A role', 'company', 'active', ids.companyA, ids.roleCompanyB, code('role_company_b'), 'Company B role', 'company', 'active', ids.companyB, ids.roleGroup, code('role_group_x'), 'Group X role', 'group', 'active', ids.group, ids.roleProjectA, code('role_project_a'), 'Project A role', 'project', 'active', ids.companyA, ids.projectA, ids.roleDisabled, code('role_disabled'), 'Disabled role', 'company', 'disabled', ids.companyA]);
    await connection.query('INSERT INTO membership_roles (membership_id, role_id, project_id) VALUES (?, ?, NULL), (?, ?, NULL), (?, ?, ?)', [ids.membershipA, ids.roleCompanyA, ids.membershipB, ids.roleCompanyB, ids.membershipA, ids.roleProjectA, ids.projectA]);
    await expectedError('membership role uniqueness with NULL project', () => connection.query('INSERT INTO membership_roles (membership_id, role_id, project_id) VALUES (?, ?, NULL)', [ids.membershipA, ids.roleCompanyA]));
    await connection.query('INSERT INTO group_membership_roles (group_membership_id, role_id) VALUES (?, ?)', [ids.groupMembership, ids.roleGroup]);
    await connection.query('INSERT INTO sessions (id, user_id, organization_id, session_hash, expires_at, active_workspace_type, active_company_id, active_membership_id) VALUES (?, ?, ?, ?, DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 1 HOUR), ?, ?, ?)', [ids.session, ids.user, ids.org, sessionHash, 'company', ids.companyA, ids.membershipA]);
    await expectedError('session workspace consistency', () => connection.query('INSERT INTO sessions (id, user_id, organization_id, session_hash, expires_at, active_workspace_type, active_company_id) VALUES (?, ?, ?, ?, DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 1 HOUR), ?, ?)', [ids.invalidSession, ids.user, ids.org, randomBytes(32).toString('base64url'), 'company', ids.companyA]));
    await expectedError('membership role foreign key', () => connection.query('INSERT INTO membership_roles (membership_id, role_id, project_id) VALUES (?, ?, ?)', [ids.membershipA, ids.roleProjectA, `${ids.projectA}_missing`]));

    const [membershipRows] = await connection.query('SELECT COUNT(*) AS count FROM user_company_memberships WHERE user_id = ? AND status = ?', [ids.user, 'active']);
    assert(Number(membershipRows[0].count) === 2, 'multi-company membership transaction check failed');
    const [groupRoleRows] = await connection.query('SELECT COUNT(*) AS count FROM group_membership_roles WHERE group_membership_id = ?', [ids.groupMembership]);
    assert(Number(groupRoleRows[0].count) === 1, 'group membership role transaction check failed');
    const [projectRoleRows] = await connection.query('SELECT COUNT(*) AS count FROM membership_roles WHERE membership_id = ? AND project_id = ?', [ids.membershipA, ids.projectA]);
    assert(Number(projectRoleRows[0].count) === 1, 'project role transaction check failed');

    await connection.rollback();
  } catch (error) {
    try { await connection.rollback(); } catch {}
    throw error;
  }

  const afterCounts = await countRows();
  assert(JSON.stringify(beforeCounts) === JSON.stringify(afterCounts), 'transaction rollback changed persisted row counts');

  console.log('MySQL organization model verification: SUCCESS');
  console.log(`Target: ${host}:${port}/${database}`);
  console.log(`Structure: verified ${expectedTables.length} organization/session tables as InnoDB utf8mb4_unicode_ci`);
  console.log('Foreign key checks: ON');
  console.log('Transaction model tests: PASSED (multi-company, group, project, role assignment, uniqueness, status, and workspace checks)');
  console.log('Rollback verification: PASSED (persisted row counts unchanged)');
} catch (error) {
  try { await connection?.rollback(); } catch {}
  console.error('MySQL organization model verification: FAILED');
  console.error(error instanceof Error ? error.message : 'unknown error');
  console.error('code=' + (error?.code ?? ''));
  console.error('sql=' + (error?.sql ?? ''));
  console.error(error?.stack ?? '');
} finally {
  try { await connection?.end(); } catch {}
}
