import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { BuyinBrowserLogins, registerBuyinBrowserLoginRoutes } from '../apps/server/src/modules/buyin-browser-login.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('both browser logins require platform authority and a valid enterprise', {skip:!process.env.DATABASE_URL,timeout:120000}, async t=>{
  const dispose=await billingTestDatabase();
  const previousBuyin=process.env.BUYIN_COLLECTOR_ENABLED,previousVideo=process.env.ENABLE_VIDEO_DOWNLOADS;
  process.env.BUYIN_COLLECTOR_ENABLED='true'; process.env.ENABLE_VIDEO_DOWNLOADS='true';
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
    await dispose();
  }
});
