import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import { billingTestDatabase } from './billing-test-database.mts';

test('retiring creator preserves accounts and grants and prevents role recreation', {
  skip: !process.env.DATABASE_URL, timeout: 30000,
}, async () => {
  const dispose = await billingTestDatabase();
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, options: '-c search_path=commerce,public' });
  const migration = await readFile(new URL('../apps/server/migrations/postgres/0080_retire_creator_role.sql', import.meta.url), 'utf8');
  try {
    await client.connect();
    for (const withExistingOperator of [false, true]) {
      await client.query('BEGIN');
      await client.query('ALTER TABLE memberships DROP CONSTRAINT memberships_role_check');
      await client.query("ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN ('brand_operator','creator','reviewer','agency_operator','platform_admin'))");
      await client.query('ALTER TABLE roles DROP CONSTRAINT roles_no_creator_check');
      const organization = randomUUID(), workspace = randomUUID(), user = randomUUID(), member = randomUUID();
      const creator = randomUUID(), operator = randomUUID();
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organization, 'Role migration']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, organization, 'Role migration']);
      await client.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, `${user}@test.invalid`, 'Keep user']);
      await client.query('INSERT INTO memberships(id,user_id,workspace_id,role) VALUES($1,$2,$3,$4)', [member, user, workspace, 'creator']);
      await client.query('INSERT INTO roles(id,code,name) VALUES($1,$2,$3)', [creator, 'creator', 'Legacy']);
      await client.query('INSERT INTO role_bindings(workspace_id,membership_id,role_id,actions) VALUES($1,$2,$3,$4)',
        [workspace, member, creator, ['content.write']]);
      const resource = randomUUID();
      await client.query('INSERT INTO role_bindings(workspace_id,membership_id,role_id,resource,resource_id,actions) VALUES($1,$2,$3,$4,$5,$6)',
        [workspace, member, creator, 'video', resource, ['videos.write']]);
      if (withExistingOperator) {
        await client.query('INSERT INTO roles(id,code,name) VALUES($1,$2,$3)', [operator, 'brand_operator', 'Operator']);
        await client.query('INSERT INTO role_bindings(workspace_id,membership_id,role_id,actions,expires_at) VALUES($1,$2,$3,$4,now())',
          [workspace, member, operator, ['content.read']]);
        await client.query('INSERT INTO role_bindings(workspace_id,membership_id,role_id,resource,resource_id,actions,expires_at) VALUES($1,$2,$3,$4,$5,$6,now())',
          [workspace, member, operator, 'video', resource, ['videos.read']]);
      }
      await client.query(migration);
      assert.equal((await client.query('SELECT role FROM memberships WHERE id=$1', [member])).rows[0].role, 'brand_operator');
      assert.equal((await client.query('SELECT display_name FROM users WHERE id=$1', [user])).rows[0].display_name, 'Keep user');
      const roles = (await client.query('SELECT id,code FROM roles')).rows;
      assert.deepEqual(roles, [{ id: withExistingOperator ? operator : creator, code: 'brand_operator' }]);
      const bindings = (await client.query('SELECT role_id,resource,actions,expires_at FROM role_bindings ORDER BY resource NULLS FIRST')).rows;
      assert.equal(bindings.length, 2);
      assert.ok(bindings.every(row => row.role_id === roles[0].id && row.expires_at === null));
      assert.deepEqual(bindings[0].actions.sort(), withExistingOperator ? ['content.read', 'content.write'] : ['content.write']);
      assert.deepEqual(bindings[1].actions.sort(), withExistingOperator ? ['videos.read', 'videos.write'] : ['videos.write']);
      for (const sql of [
        `UPDATE memberships SET role='creator' WHERE id='${member}'`,
        `INSERT INTO roles(code,name) VALUES('creator','Legacy')`,
        `INSERT INTO roles(code,name) VALUES(' Creator ','Legacy')`,
      ]) {
        await client.query('SAVEPOINT rejected_role');
        await assert.rejects(client.query(sql), (error: { code?: string }) => error.code === '23514');
        await client.query('ROLLBACK TO SAVEPOINT rejected_role');
      }
      await client.query('ROLLBACK');
    }
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
    await dispose();
  }
});
