import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadRuntimeConfig, saveRuntimeConfig, withConfigClient, encryptValue, decryptValue } from '@longdao/runtime-config';
import { writeDesktopPort } from '../scripts/deploy-buyin-plugin-desktop.mjs';
import { billingTestDatabase } from './billing-test-database.mts';
import { runtimeConfigFixture } from './runtime-config-fixture.mts';

test('PostgreSQL configuration is authoritative, encrypted, repeat-import safe and required at startup',
  {skip:!process.env.DATABASE_URL,timeout:90000},async t=>{
  const dispose=await billingTestDatabase();
  let fixture:Awaited<ReturnType<typeof runtimeConfigFixture>>|undefined;
  try {
    fixture=await runtimeConfigFixture(process.env.DATABASE_URL!);
    const {bootstrap,file,directory}=fixture;
    await saveRuntimeConfig(bootstrap,{SMTP_PASS:'fixture-private-mail',REDIS_URL:'redis://database-value:6379',DRAFT_FIRST_ENABLED:'true'});
    await t.test('only encrypted values are stored, no root keys enter the table',async()=>{
      const result=await withConfigClient(bootstrap,client=>client.query('SELECT key, encrypted_value FROM commerce.runtime_configuration'));
      assert.doesNotMatch(JSON.stringify(result.rows),/fixture-private-mail|redis:\/\//);
      assert.ok(!result.rows.some(row=>row.key==='SETTINGS_ENCRYPTION_KEY'));
    });
    await t.test('inherited values and old env file cannot override the database',async()=>{
      await writeFile(join(directory,'.env'),'SMTP_PASS=legacy-value\nREDIS_URL=redis://legacy-value');
      const env:Record<string,string|undefined>={APP_BOOTSTRAP_FILE:file,SMTP_PASS:'inherited-value',REDIS_URL:'redis://wrong',WEB_ORIGIN:'wrong',PORT:'4998'};
      await loadRuntimeConfig(directory,env);
      assert.equal(env.SMTP_PASS,'fixture-private-mail');assert.equal(env.REDIS_URL,'redis://database-value:6379');
      assert.equal(env.WEB_ORIGIN,undefined);assert.equal(env.PORT,'4998');
    });
    await t.test('re-import preserves settings changed in PostgreSQL',async()=>{
      await saveRuntimeConfig(bootstrap,{SMTP_PASS:'obsolete-import'},{overwrite:false});
      const env:Record<string,string|undefined>={APP_BOOTSTRAP_FILE:file};await loadRuntimeConfig(directory,env);
      assert.equal(env.SMTP_PASS,'fixture-private-mail');
      await saveRuntimeConfig(bootstrap,{SMTP_PASS:'revised-mail'});
      await loadRuntimeConfig(directory,env);assert.equal(env.SMTP_PASS,'revised-mail');
      const result=await withConfigClient(bootstrap,client=>client.query("SELECT revision::text FROM commerce.runtime_configuration WHERE key='SMTP_PASS'"));
      assert.equal(result.rows[0].revision,'2');
    });
    await t.test('Node preload works without --env-file and ignores poisoned connection variables',async()=>{
      const result=await promisify(execFile)(process.execPath,['--import','./scripts/register-runtime-config.mjs','--input-type=module','-e',
        "if(process.env.SMTP_PASS!=='revised-mail'||process.env.ENABLE_WORKERS!=='false')process.exit(2);console.log('postgresql-config-ok')"],
        {cwd:process.cwd(),windowsHide:true,env:{...process.env,APP_BOOTSTRAP_FILE:file,DATABASE_URL:'postgresql://invalid/private',SMTP_PASS:'wrong'}});
      assert.equal(result.stdout.trim(),'postgresql-config-ok');assert.doesNotMatch(result.stdout+result.stderr,/revised-mail|postgresql:\/\//);
    });
    await t.test('desktop deployment only enables an unset port and re-enables an explicit rollback', async () => {
      const key = 'BUYIN_PLUGIN_DESKTOP_VNC_PORT';
      const setPort = (port: string) => withConfigClient(bootstrap, client => writeDesktopPort(client, bootstrap, port, { encryptValue, decryptValue }));
      assert.equal(await setPort('5900'), 'POSTGRESQL_CONFIGURATION_SAVED');
      assert.equal(await setPort('5900'), 'CONFIGURATION_ALREADY_SET');
      assert.equal(await setPort('5901'), 'DIFFERENT_VNC_PORT_ALREADY_CONFIGURED');
      const readPort = () => withConfigClient(bootstrap, async client => (await client.query(
        'SELECT encrypted_value, revision::int FROM commerce.runtime_configuration WHERE key=$1', [key],
      )).rows[0]);
      assert.equal((await readPort()).revision, 1);
      await saveRuntimeConfig(bootstrap, { [key]: '' });
      assert.equal(await setPort('5901'), 'POSTGRESQL_CONFIGURATION_SAVED');
      const row = await readPort();
      assert.equal(row.revision, 3);
      assert.equal(decryptValue(key, row.encrypted_value, bootstrap.configEncryptionKey), '5901');
    });
    await t.test('the collector reads its deployment extension ID from the database snapshot', async () => {
      const key = 'BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID';
      const id = 'abcdefghijklmnop'.repeat(2);
      const env = { APP_BOOTSTRAP_FILE: file, [key]: 'a'.repeat(32) };
      await loadRuntimeConfig(directory, env);
      assert.equal(env[key], undefined);
      await saveRuntimeConfig(bootstrap, { [key]: id });
      await loadRuntimeConfig(directory, env);
      assert.equal(env[key], id);
    });
    await t.test('missing initialization is an actionable error, never env fallback',async()=>{
      await withConfigClient(bootstrap,client=>client.query('DELETE FROM commerce.runtime_configuration_state'));
      await assert.rejects(loadRuntimeConfig(directory,{APP_BOOTSTRAP_FILE:file,SMTP_PASS:'fallback'}),/NOT_INITIALIZED/);
      await saveRuntimeConfig(bootstrap,{});
    });
    await t.test('tampered encrypted values fail closed without leaking plaintext',async()=>{
      await withConfigClient(bootstrap,client=>client.query("UPDATE commerce.runtime_configuration SET encrypted_value=jsonb_set(encrypted_value,'{tag}','\"AAAA\"') WHERE key='SMTP_PASS'"));
      await assert.rejects(loadRuntimeConfig(directory,{APP_BOOTSTRAP_FILE:file}),/DECRYPTION_FAILED/);
    });
  }finally {await fixture?.dispose();await dispose();}
});
