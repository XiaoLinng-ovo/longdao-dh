import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
import { closeDatabase, query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { BuyinBrowserLogins, registerBuyinBrowserLoginRoutes } from '../apps/server/src/modules/buyin-browser-login.ts';
import { postgresBuyinBrowserBindings } from '../apps/server/src/modules/buyin-browser-binding.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('both browser logins require platform authority and a valid enterprise', {skip:!process.env.DATABASE_URL,timeout:120000}, async t=>{
  const dispose=await billingTestDatabase();
  const previousBuyin=process.env.BUYIN_COLLECTOR_ENABLED,previousVideo=process.env.ENABLE_VIDEO_DOWNLOADS;
  const previousPlugin=process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS;
  process.env.BUYIN_COLLECTOR_ENABLED='true'; process.env.ENABLE_VIDEO_DOWNLOADS='true';
  process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS='false';
  const app=Fastify();
  let starts=0,sends=0;
  app.setErrorHandler((error,_request,reply)=>{
    if(error instanceof HttpError)return reply.code(error.statusCode).send({code:error.code});
    return reply.code(500).send({code:'UNEXPECTED',message:error.message});
  });
  async function fixture(role='tenant_admin',admin=true){
    const id=randomUUID(),workspaceId=randomUUID(),organizationId=randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[organizationId,'Login authorization test']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[workspaceId,organizationId,'Login test']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[id,`${id}@login.invalid`,'Login test']);
    await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[id,workspaceId,role]);
    if(admin)await query('INSERT INTO platform_administrators(user_id) VALUES($1) ON CONFLICT DO NOTHING',[id]);
    else await query('DELETE FROM platform_administrators WHERE user_id=$1',[id]);
    return {id,workspaceId,organizationId,token:(await createSession(id,workspaceId)).token};
  }
  type User=Awaited<ReturnType<typeof fixture>>;
  async function call(user:Pick<User,'token'>|null,method:'GET'|'POST'|'DELETE',url:string,payload?:unknown,status=200){
    const response=await app.inject({method,url,headers:user?{authorization:`Bearer ${user.token}`}:{},...(payload===undefined?{}:{payload})});
    assert.equal(response.statusCode,status,response.body);
    return response.json();
  }
  async function denied(user:Pick<User,'token'>|null,prefix:string,status:number,code:string){
    const before=starts;
    for(const [method,url,payload] of [
      ['GET',prefix,undefined],['POST',prefix,undefined],
      ['POST',`${prefix}/command`,{id:randomUUID(),type:'refresh'}],
      ['DELETE',`${prefix}?id=${randomUUID()}`,undefined],
    ] as const)assert.equal((await call(user,method,url,payload,status)).code,code);
    assert.equal(starts,before,'denied requests must never start a browser');
  }
  try{
    for(const kind of ['buyin','video'] as const){
      const manager=new BuyinBrowserLogins(async onMessage=>{
        starts++;
        onMessage({type:'state',status:'waiting',image:'aGVsbG8='});
        return {send(){sends++;},async close(){}};
      },Date.now,kind==='video'?'douyin':'buyin');
      await registerBuyinBrowserLoginRoutes(app,manager,`/api/v1/${kind}-browser-login`);
    }
    const admin=await fixture(),legacy=await fixture('platform_admin'),ordinary=await fixture('tenant_admin',false),forged=await fixture('platform_admin',false);
    for(const kind of ['buyin','video']){
      const prefix=`/api/v1/${kind}-browser-login`;
      await t.test(`${kind}: enterprise administrator membership does not block a real platform administrator`,async()=>{
        for(const user of [admin,legacy]){
          const login=(await call(user,'POST',prefix)).data;
          assert.ok(login.id);
          const status=await call(user,'GET',prefix);
          assert.equal(status.data.status,'waiting');
          assert.ok(status.data.image);
          const before=sends;
          assert.equal((await call(user,'POST',`${prefix}/command`,{id:login.id,type:'refresh'})).data.accepted,true);
          assert.equal(sends,before+1);
          await call(user,'DELETE',`${prefix}?id=${login.id}`);
        }
      });
      await t.test(`${kind}: all four operations reject anonymous and ordinary enterprise admins`,async()=>{
        await denied(null,prefix,401,'UNAUTHENTICATED');
        await denied(ordinary,prefix,403,'PLATFORM_ADMIN_REQUIRED');
        await denied(forged,prefix,401,'UNAUTHENTICATED');
      });
      await t.test(`${kind}: no tenant context or revoked enterprise membership denies access`,async()=>{
        await denied({token:(await createSession(admin.id,null)).token},prefix,403,'WORKSPACE_ACCESS_DENIED');
        const removed=await fixture();
        await query("UPDATE memberships SET status='removed' WHERE user_id=$1",[removed.id]);
        await denied(removed,prefix,403,'WORKSPACE_ACCESS_DENIED');
        const suspended=await fixture();
        await query("UPDATE organizations SET status='suspended' WHERE id=$1",[suspended.organizationId]);
        await denied(suspended,prefix,403,'WORKSPACE_ACCESS_DENIED');
      });
      await t.test(`${kind}: sessions cannot be read, controlled or cancelled by another administrator or workspace`,async()=>{
        const login=(await call(admin,'POST',prefix)).data;
        const other=await fixture();
        await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[other.id,admin.workspaceId]);
        const otherAdministrator={token:(await createSession(other.id,admin.workspaceId)).token};
        await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[admin.id,other.workspaceId]);
        const otherWorkspace={token:(await createSession(admin.id,other.workspaceId)).token};
        for(const user of [other,otherAdministrator,otherWorkspace]){
          assert.equal((await call(user,'GET',prefix)).data.status,'disconnected');
          await call(user,'POST',`${prefix}/command`,{id:login.id,type:'refresh'},409);
          await call(user,'DELETE',`${prefix}?id=${login.id}`);
          assert.equal((await call(admin,'GET',prefix)).data.id,login.id);
        }
        await call(admin,'DELETE',`${prefix}?id=${login.id}`);
      });
      await t.test(`${kind}: revoking platform authority blocks an existing login immediately`,async()=>{
        const revoked=await fixture();
        await call(revoked,'POST',prefix);
        await query('DELETE FROM platform_administrators WHERE user_id=$1',[revoked.id]);
        await denied(revoked,prefix,403,'PLATFORM_ADMIN_REQUIRED');
      });
    }
  }finally{
    await app.close();
    if(previousBuyin===undefined)delete process.env.BUYIN_COLLECTOR_ENABLED;else process.env.BUYIN_COLLECTOR_ENABLED=previousBuyin;
    if(previousVideo===undefined)delete process.env.ENABLE_VIDEO_DOWNLOADS;else process.env.ENABLE_VIDEO_DOWNLOADS=previousVideo;
    if(previousPlugin===undefined)delete process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS;else process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS=previousPlugin;
    await dispose();
  }
});

test('dedicated Buyin Chrome restores only a verified binding after API restart', {skip:!process.env.DATABASE_URL,timeout:120000}, async () => {
  const dispose = await billingTestDatabase();
  const config = { BUYIN_COLLECTOR_ENABLED: 'true', BUYIN_COLLECTOR_PLUGIN_DOWNLOADS: 'true',
    BUYIN_COLLECTOR_CDP_URL: 'http://localhost:9222', BUYIN_COLLECTOR_HEADLESS: 'false' };
  const previous = Object.keys(config).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, config);
  type Factory = NonNullable<ConstructorParameters<typeof BuyinBrowserLogins>[0]>;
  type Emit = Parameters<Factory>[0];
  const drivers: { emit: Emit; closed: boolean }[] = [];
  const factory: Factory = async emit => {
    const driver = { emit, closed: false };
    drivers.push(driver);
    return { send() {}, async close() { driver.closed = true; } };
  };
  let now = Date.now();
  const managers: BuyinBrowserLogins[] = [];
  function newApi() {
    const manager = new BuyinBrowserLogins(factory, () => now);
    managers.push(manager);
    return manager;
  }
  const ready = (driver: typeof drivers[number]) => {
    driver.emit({ type: 'endpoint', endpoint: config.BUYIN_COLLECTOR_CDP_URL });
    driver.emit({ type: 'state', status: 'ready' });
  };
  try {
    const organizationId = randomUUID(), workspaceId = randomUUID(), actorId = randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId,'Buyin test']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId,organizationId,'Buyin test']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [actorId,`${actorId}@login.invalid`,'Buyin test']);
    const first = newApi();
    const unverified = await first.start(workspaceId, actorId);
    drivers[0].emit({ type: 'state', status: 'waiting', image: 'aGVsbG8=' });
    assert.equal((await first.get(workspaceId, actorId)).status, 'waiting');
    assert.equal(await postgresBuyinBrowserBindings.get(), undefined);
    await first.cancel(workspaceId, actorId, unverified.id);
    ready(drivers[0]);
    assert.equal((await first.get(workspaceId, actorId)).status, 'disconnected');
    assert.equal(await postgresBuyinBrowserBindings.get(), undefined);

    await first.start(workspaceId, actorId);
    ready(drivers[1]);
    assert.equal((await first.get(workspaceId, actorId)).status, 'ready');
    const binding = await postgresBuyinBrowserBindings.get();
    assert.deepEqual(Object.keys(binding!).sort(), ['actorId','browserKey','id','workspaceId']);
    assert.equal(binding?.workspaceId, workspaceId);
    assert.equal(binding?.actorId, actorId);
    await first.close();
    await closeDatabase();
    assert.ok(drivers[1].closed);

    const restarted = newApi();
    for (const scope of [[workspaceId, randomUUID()], [randomUUID(), actorId]] as const) {
      assert.equal((await restarted.get(...scope)).status, 'disconnected');
      await assert.rejects(restarted.start(...scope), { code: 'BUYIN_LOGIN_ALREADY_BOUND' });
    }
    assert.equal(drivers.length, 2);
    const polls = await Promise.all(Array.from({length: 8}, () => restarted.get(workspaceId, actorId)));
    assert.ok(polls.every(result => result.status === 'starting' && result.id === polls[0].id));
    assert.equal(drivers.length, 3);
    drivers[2].emit({ type: 'error', code: 'BUYIN_LOGIN_CHROME_DISCONNECTED' });
    now += 10 * 60_000;
    for (let i = 0; i < 3; i++) {
      const failed = await restarted.get(workspaceId, actorId);
      assert.equal(failed.status, 'failed');
      assert.match(failed.error!, /未连接到本机专用 Chrome/);
    }
    assert.equal(drivers.length, 3, 'failed automatic checks do not loop, even after expiration');

    const retry = await restarted.start(workspaceId, actorId);
    drivers[3].emit({ type: 'state', status: 'waiting', image: 'aGVsbG8=' });
    assert.equal((await restarted.get(workspaceId, actorId)).status, 'waiting');
    ready(drivers[3]);
    const restored = await restarted.get(workspaceId, actorId);
    assert.equal(restored.status, 'ready');
    assert.equal(restored.id, retry.id);
    assert.equal(restored.image, undefined);
    assert.deepEqual(await postgresBuyinBrowserBindings.get(), binding);

    process.env.BUYIN_COLLECTOR_CDP_URL = 'http://localhost:9223';
    const changed = await restarted.get(workspaceId, actorId);
    assert.equal(changed.status, 'failed');
    assert.match(changed.error!, /配置已变更/);
    assert.equal(drivers.length, 4);
    await restarted.cancel(workspaceId, actorId, changed.id);
    ready(drivers[3]);
    assert.equal(await postgresBuyinBrowserBindings.get(), undefined);
    await restarted.close();
    assert.equal((await newApi().get(workspaceId, actorId)).status, 'disconnected');
    assert.equal(drivers.length, 4);

    process.env.BUYIN_COLLECTOR_CDP_URL = config.BUYIN_COLLECTOR_CDP_URL;
    let resumeSave!: () => void;
    const gate = new Promise<void>(resolve => { resumeSave = resolve; });
    let beganSave!: () => void;
    const saving = new Promise<void>(resolve => { beganSave = resolve; });
    const racing = new BuyinBrowserLogins(factory, () => now, 'buyin', {
      ...postgresBuyinBrowserBindings,
      async insert(value) { beganSave(); await gate; return postgresBuyinBrowserBindings.insert(value); },
    });
    managers.push(racing);
    const pending = await racing.start(workspaceId, actorId);
    ready(drivers[4]);
    await saving;
    const disconnect = racing.cancel(workspaceId, actorId, pending.id);
    resumeSave();
    await disconnect;
    assert.equal(await postgresBuyinBrowserBindings.get(), undefined, 'disconnect wins over an in-flight verified save');
    assert.equal((await racing.get(workspaceId, actorId)).status, 'disconnected');
  } finally {
    await Promise.all(managers.map(manager => manager.close()));
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await dispose();
  }
});
