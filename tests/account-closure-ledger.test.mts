import assert from 'node:assert/strict';
import { createHmac, hkdfSync, randomUUID, randomBytes } from 'node:crypto';
import { readFile, writeFile, unlink, mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { initializeClosureLedger, readClosureLedger, appendClosureEvent } from '../apps/server/src/infrastructure/account-closure-ledger.ts';
import { closureLedgerFixture } from './account-closure-test-fixture.mts';
import { encryptSecret, decryptSecret } from '../apps/server/src/modules/settings/secrets.ts';

test('minimal independent ledger fails closed and persists no contact or credentials', async t => {
  const fixture = await closureLedgerFixture();
  const failure = { code:'ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE' };
  const user=randomUUID(),job=randomUUID();
  const file=join(process.env.ACCOUNT_CLOSURE_LEDGER_DIR!,'closures.json');
  try {
    await t.test('missing ledger never silently initializes', async()=>{await assert.rejects(readClosureLedger(),failure);});
    await t.test('explicit init cannot overwrite an existing ledger',async()=>{
      const value=await initializeClosureLedger();
      assert.equal(value.events.length,0);assert.equal(value.version,2);
      assert.equal('keyDerivation' in value && value.keyDerivation,'settings-hkdf-sha256-v1');
      assert.equal(process.env.ACCOUNT_CLOSURE_LEDGER_SECRET,undefined);
      await assert.rejects(initializeClosureLedger(),failure);
    });
    await t.test('idempotent append chains minimal signed events',async()=>{
      await appendClosureEvent(user,job,'requested');await appendClosureEvent(user,job,'requested');
      const value=(await appendClosureEvent(user,job,'closed'))!;
      assert.equal(value.events.length,2);assert.equal(value.events[1].previous,value.events[0].hash);
      assert.deepEqual(Object.keys(value.events[0]).sort(),['at','hash','jobId','kind','previous','sequence','userId']);
      assert.equal(/email|password|recipient|resultToken|commandKey/.test(await readFile(file,'utf8')),false);
      await assert.rejects(appendClosureEvent(user,randomUUID(),'requested'),failure);
    });
    await t.test('wrong key or identity, tampering and truncation fail closed',async()=>{
      const key=process.env.SETTINGS_ENCRYPTION_KEY!;
      process.env.SETTINGS_ENCRYPTION_KEY=randomBytes(32).toString('base64url');
      await assert.rejects(readClosureLedger(),failure);process.env.SETTINGS_ENCRYPTION_KEY=key;
      const id=process.env.ACCOUNT_CLOSURE_LEDGER_ID!;process.env.ACCOUNT_CLOSURE_LEDGER_ID=randomUUID();
      await assert.rejects(readClosureLedger(),failure);process.env.ACCOUNT_CLOSURE_LEDGER_ID=id;
      const original=await readFile(file,'utf8');
      for(const altered of [original.slice(0,-8),original.replace(user,randomUUID()),JSON.stringify({...JSON.parse(original),email:'forbidden@fixture.test'}),
        original.replace('settings-hkdf-sha256-v1','settings-hkdf-sha256-v2'),JSON.stringify({...JSON.parse(original),version:3}),
        JSON.stringify({...JSON.parse(original),version:1})]) {
        await writeFile(file,altered);await assert.rejects(readClosureLedger(),failure);
      }
      await writeFile(file,original);
    });
    await t.test('concurrent/stale lock refuses writes without deleting another writer lock',async()=>{
      const lock=join(process.env.ACCOUNT_CLOSURE_LEDGER_DIR!,'.writer.lock');await writeFile(lock,'fixture');
      await assert.rejects(appendClosureEvent(randomUUID(),randomUUID(),'requested'),failure);
      assert.equal(await readFile(lock,'utf8'),'fixture');await unlink(lock);
      const outcomes=await Promise.allSettled([appendClosureEvent(randomUUID(),randomUUID(),'requested'),appendClosureEvent(randomUUID(),randomUUID(),'requested')]);
      assert.ok(outcomes.some(result=>result.status==='fulfilled'));
      assert.ok((await readClosureLedger())!.events.length>=3);
    });
    await t.test('weak/shared keys and repository-relative ledger paths are rejected',async()=>{
      const key=process.env.SETTINGS_ENCRYPTION_KEY!,directory=process.env.ACCOUNT_CLOSURE_LEDGER_DIR!;
      for(const invalid of ['', 'weak', 'x'.repeat(64), 'longdao-local-development-settings-key']) {
        process.env.SETTINGS_ENCRYPTION_KEY=invalid;await assert.rejects(readClosureLedger(),failure);
      }
      process.env.SETTINGS_ENCRYPTION_KEY=key;process.env.ACCOUNT_CLOSURE_LEDGER_DIR='.local/ledger';await assert.rejects(readClosureLedger(),failure);
      process.env.ACCOUNT_CLOSURE_LEDGER_DIR=process.cwd();await assert.rejects(readClosureLedger(),failure);
      process.env.ACCOUNT_CLOSURE_LEDGER_DIR=directory;
    });
    await t.test('production boot refuses an invalid ledger before starting workers or listening',async()=>{
      await assert.rejects(promisify(execFile)(process.execPath,['--import','tsx','apps/server/src/index.ts'],{
        cwd:process.cwd(),timeout:45000,windowsHide:true,
        env:{...process.env,NODE_ENV:'production',ENABLE_WORKERS:'true',ACCOUNT_CLOSURE_LEDGER_REQUIRED:'false',ACCOUNT_CLOSURE_LEDGER_ID:randomUUID()},
      }), (error:any)=>error.code===1 && error.stderr.includes('ACCOUNT_CLOSURE_RECOVERY_REQUIRED: startup blocked before workers/listener.')
        && !error.stdout.includes('Server listening'));
    });
  } finally { await fixture.restore(); }
});

test('derived ledger version and backup contract',async t=>{
  const fixture=await closureLedgerFixture();const failure={code:'ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE'};
  const file=join(process.env.ACCOUNT_CLOSURE_LEDGER_DIR!,'closures.json');
  const master=process.env.SETTINGS_ENCRYPTION_KEY!;
  const emailKey=process.env.EMAIL_VERIFICATION_SECRET,smtp=process.env.SMTP_PASS;
  const encryptedSettings=encryptSecret('previously-saved-smtp-fixture');
  try {
    await t.test('HKDF context and ledger ID bind a distinct key, never stored with the ledger',async()=>{
      const ledger=await initializeClosureLedger();
      const key=Buffer.from(hkdfSync('sha256',Buffer.from(master,'utf8'),
        Buffer.from('longdao:account-closure-ledger:salt:v1:'+fixture.id),
        Buffer.from('longdao:account-closure-ledger:hmac-sha256:v1'),32));
      const body={version:2,id:fixture.id,keyDerivation:'settings-hkdf-sha256-v1',events:[]};
      const hmac=(value:string|Buffer)=>createHmac('sha256',value).update(JSON.stringify(body)).digest('hex');
      assert.equal(ledger.signature,hmac(key));assert.notEqual(ledger.signature,hmac(master));
      const differentPurpose=Buffer.from(hkdfSync('sha256',Buffer.from(master),
        Buffer.from('longdao:account-closure-ledger:salt:v1:'+fixture.id),Buffer.from('longdao:other-purpose:v1'),32));
      assert.notEqual(ledger.signature,hmac(differentPurpose));
      const differentLedger=Buffer.from(hkdfSync('sha256',Buffer.from(master),
        Buffer.from('longdao:account-closure-ledger:salt:v1:'+randomUUID()),Buffer.from('longdao:account-closure-ledger:hmac-sha256:v1'),32));
      assert.notEqual(ledger.signature,hmac(differentLedger));
      const saved=await readFile(file,'utf8');assert.equal(saved.includes(master),false);assert.equal(saved.includes(key.toString('base64url')),false);
    });
    await t.test('initialization preserves existing keys and decryptability of saved SMTP settings',()=>{
      assert.equal(process.env.SETTINGS_ENCRYPTION_KEY,master);
      assert.equal(process.env.EMAIL_VERIFICATION_SECRET,emailKey);
      assert.equal(process.env.SMTP_PASS,smtp);
      assert.equal(decryptSecret(encryptedSettings),'previously-saved-smtp-fixture');
    });
    await t.test('SMTP/verification/legacy keys cannot replace the settings master or alter v2 signatures',async()=>{
      const before=await readFile(file,'utf8');
      process.env.EMAIL_VERIFICATION_SECRET=randomBytes(32).toString('base64url');process.env.SMTP_PASS='unrelated-smtp-fixture';
      process.env.ACCOUNT_CLOSURE_LEDGER_SECRET='invalid-legacy-key';
      assert.equal((await readClosureLedger())!.version,2);assert.equal(await readFile(file,'utf8'),before);
      delete process.env.SETTINGS_ENCRYPTION_KEY;await assert.rejects(readClosureLedger(),failure);
      process.env.SETTINGS_ENCRYPTION_KEY=process.env.EMAIL_VERIFICATION_SECRET;await assert.rejects(readClosureLedger(),failure);
      process.env.SETTINGS_ENCRYPTION_KEY=master;assert.equal((await readClosureLedger())!.version,2);
      delete process.env.ACCOUNT_CLOSURE_LEDGER_SECRET;
    });
    await t.test('a fresh process can read v2 from backed-up master and ledger with no third secret',async()=>{
      const code="const {readClosureLedger}=await import('./apps/server/src/infrastructure/account-closure-ledger.ts');const ledger=await readClosureLedger();console.log(JSON.stringify({version:ledger.version,events:ledger.events.length}));";
      const result=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',code],{cwd:process.cwd(),env:{...process.env},windowsHide:true,timeout:15000});
      assert.deepEqual(JSON.parse(result.stdout.trim()),{version:2,events:0});
    });
    await t.test('master rotation cannot silently resign, and restoring the exact master recovers access',async()=>{
      const before=await readFile(file,'utf8');process.env.SETTINGS_ENCRYPTION_KEY=randomBytes(32).toString('base64url');
      await assert.rejects(appendClosureEvent(randomUUID(),randomUUID(),'requested'),failure);
      assert.equal(await readFile(file,'utf8'),before);process.env.SETTINGS_ENCRYPTION_KEY=master;
      const ledger=(await appendClosureEvent(randomUUID(),randomUUID(),'requested'))!;assert.equal(ledger.version,2);assert.equal(ledger.events.length,1);
    });
  } finally {
    if(emailKey===undefined)delete process.env.EMAIL_VERIFICATION_SECRET;else process.env.EMAIL_VERIFICATION_SECRET=emailKey;
    if(smtp===undefined)delete process.env.SMTP_PASS;else process.env.SMTP_PASS=smtp;
    await fixture.restore();
  }
});

test('legacy v1 keeps its original signing contract and never falls back to a derived key',async()=>{
  const fixture=await closureLedgerFixture(),failure={code:'ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE'};
  const directory=process.env.ACCOUNT_CLOSURE_LEDGER_DIR!,file=join(directory,'closures.json'),key=randomBytes(32).toString('base64url');
  try {
    await mkdir(directory);const body={version:1,id:fixture.id,events:[]};
    await writeFile(file,JSON.stringify({...body,signature:createHmac('sha256',key).update(JSON.stringify(body)).digest('hex')}));
    await assert.rejects(readClosureLedger(),failure);
    process.env.ACCOUNT_CLOSURE_LEDGER_SECRET=key;assert.equal((await readClosureLedger())!.version,1);
    const value=(await appendClosureEvent(randomUUID(),randomUUID(),'requested'))!;
    assert.equal(value.version,1);assert.equal('keyDerivation' in value,false);
    const {signature,...signed}=value;assert.equal(signature,createHmac('sha256',key).update(JSON.stringify(signed)).digest('hex'));
    const saved=await readFile(file,'utf8');process.env.ACCOUNT_CLOSURE_LEDGER_SECRET=randomBytes(32).toString('base64url');
    await assert.rejects(appendClosureEvent(randomUUID(),randomUUID(),'requested'),failure);assert.equal(await readFile(file,'utf8'),saved);
    process.env.ACCOUNT_CLOSURE_LEDGER_SECRET=key;assert.equal((await readClosureLedger())!.version,1);
  } finally {await fixture.restore();}
});

test('invalid master rejects initialization before creating a ledger directory',async()=>{
  const fixture=await closureLedgerFixture();
  try {
    process.env.SETTINGS_ENCRYPTION_KEY='weak';
    await assert.rejects(initializeClosureLedger(),{code:'ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE'});
    await assert.rejects(access(process.env.ACCOUNT_CLOSURE_LEDGER_DIR!),{code:'ENOENT'});
  } finally {await fixture.restore();}
});
