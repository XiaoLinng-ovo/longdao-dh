import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { cleanAccountIdentityCopies } from '../apps/server/src/modules/account-identity-cleanup.ts';
import { idempotencyOnSend } from '../apps/server/src/infrastructure/idempotency.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { sweepAccountLifecycle } from '../apps/server/src/workers/account-lifecycle.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { inspectAccountLifecycle } from '../scripts/account-lifecycle-release-check.mts';
import { getPool } from '../apps/server/src/infrastructure/postgres.ts';

test('identity copy cleanup uses disposable records only', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const row = async (sql: string, values: unknown[] = []) => (await query(sql, values))!.rows[0];
  const owner = randomUUID(), other = randomUUID(), workspace = randomUUID(), org = randomUUID();
  const email = owner + '@identity.fixture.test';
  async function cache(userId: string, path: string, data: unknown) {
    const key = randomUUID(), requestHash = randomUUID();
    await query(
      `INSERT INTO idempotency_records(workspace_id,user_id,http_method,request_path,idempotency_key,request_hash,response_status,response_body,expires_at)
       VALUES($1,$2,'POST',$3,$4,$5,200,$6::jsonb,now()+interval '1 day')`,
      [workspace,userId,path,key,requestHash,JSON.stringify({data})]);
    return { key, requestHash, workspaceId: workspace, userId, method: 'POST', path };
  }
  try {
    await query('INSERT INTO users(id,email,display_name,password_hash,phone) VALUES($1,$2,$3,$4,$5),($6,$7,$8,NULL,NULL)',
      [owner,email,'Private Name','fixture-password-hash','13800000000',other,other+'@identity.fixture.test','Other Member']);
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org,'Identity fixture']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace,org,'Fixture']);
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'team',now()+interval '30 days')", [org,other]);
    const task = randomUUID();
    await query("INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,idempotency_key) VALUES($1,$2,$3,'storyboard',$4)", [task,workspace,owner,randomUUID()]);
    const assets: string[] = [], resources: string[] = [];
    for (const category of ['image','video','ai-video']) {
      const asset = randomUUID(), resource = randomUUID(); assets.push(asset); resources.push(resource);
      await query(
        `INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata)
         VALUES($1,$2,'fixture',$3,$4,$5,12,'ready',$6::jsonb)`,
        [asset,workspace,asset,category==='image'?'image':'video',category==='image'?'image/png':'video/mp4',JSON.stringify({businessContact:email})]);
      await query('INSERT INTO resource_items(id,workspace_id,category,canonical_key,title,asset_id) VALUES($1,$2,$3,$4,$5,$6)',
        [resource,workspace,category,asset,'Shared business resource',asset]);
      await query("INSERT INTO resource_item_sources(workspace_id,user_id,resource_id,source_type,source_id) VALUES($1,$2,$3,'upload',$4)", [workspace,owner,resource,asset]);
    }
    const material = randomUUID(), snapshot = randomUUID();
    await query("UPDATE generation_tasks SET status='succeeded',output_asset_id=$2,provider_result=$3::jsonb WHERE id=$1",[task,assets[2],JSON.stringify({receipt:'preserve-provider-receipt'})]);
    await query('INSERT INTO video_materials(id,workspace_id,asset_id,title) VALUES($1,$2,$3,$4)', [material,workspace,assets[1],'Business video']);
    await query('INSERT INTO video_favorites(workspace_id,user_id,material_id) VALUES($1,$2,$3)', [workspace,owner,material]);
    await query('INSERT INTO video_likes(workspace_id,user_id,material_id) VALUES($1,$2,$3)', [workspace,owner,material]);
    await query('INSERT INTO selection_snapshots(id,workspace_id,name,created_by) VALUES($1,$2,$3,$4)', [snapshot,workspace,'Business snapshot',owner]);
    await query("INSERT INTO selection_snapshot_items(snapshot_id,product_snapshot,image_asset_id,source_slot,archive_status) VALUES($1,$2::jsonb,$3,'fixture','ready')",[snapshot,JSON.stringify({title:'Shared product snapshot',businessContact:email}),assets[0]]);
    await createSession(owner,null); await createSession(other,null);
    const invites = [randomUUID(),randomUUID(),randomUUID(),randomUUID()];
    for (let index=0;index<invites.length;index++) await query(
      `INSERT INTO enterprise_invitations(id,workspace_id,email,role,token_hash,created_by,token_secret,accepted_by,used_at)
       VALUES($1,$2,$3,'brand_operator',$4,$5,$6::jsonb,$7,CASE WHEN $7::uuid IS NULL THEN NULL ELSE now() END)`,
      [invites[index],workspace,index===2?'previous@identity.fixture.test':email,randomUUID(),other,
        JSON.stringify({fixture:'encrypted-invitation'}),index===0?null:index===3?other:owner]);
    const billing = (await row('INSERT INTO billing_invitations(email,token_hash,created_by) VALUES($1,$2,$3) RETURNING id', [email,randomUUID(),other])).id;
    await query(
      `INSERT INTO registration_email_verification_codes(email,source_email,subject_user_id,code_hash,expires_at,purpose)
       VALUES($1,NULL,$2,'fixture-hash',now()+interval '1 hour','account_closure'),
         ('new@identity.fixture.test',$1,$2,'fixture-hash',now()+interval '1 hour','email_change'),
         ($1,NULL,NULL,'fixture-hash',now()+interval '1 hour','registration'),
         ('other@identity.fixture.test',$1,$3,'fixture-hash',now()+interval '1 hour','email_change')`, [email,owner,other]);
    const ownCache = await cache(owner,'/api/v1/fixture',{email,displayName:'Private Name',phone:'13800000000'});
    const inviteCache = await cache(other,'/api/v1/enterprise/invitations',{id:invites[0],email,code:'private-code'});
    const billingCache = await cache(other,'/api/v1/platform-billing/invitations',{id:billing,email,code:'private-code'});
    const keepCache = await cache(other,'/api/v1/business',{title:email});
    const audit = (await row(
      `INSERT INTO audit_logs(actor_user_id,action,resource_type,resource_id,request_id,result,details)
       VALUES($1,'auth.profile.update','user',$1,'fixture','success',$2::jsonb) RETURNING id`,
      [owner,JSON.stringify({email,phone:'13800000000',displayName:'Private Name',actorEmail:email,
        before:{email,role:'member'},after:{displayName:'Private Name',status:'active'},business:{email},reason:'retain evidence'})])).id;
    const diagnostics = (await row(
      `INSERT INTO task_failure_logs(source,task_id,workspace_id,error_code,error_message,details)
       VALUES('fixture',$1,$2,'FIXTURE',$3,$4::jsonb) RETURNING id`,
      [task,workspace,'upstream '+email,JSON.stringify({email,stage:'submit'})])).id;

    await t.test('active or suspended accounts cannot invoke identity deletion', async () => {
      await assert.rejects(withTransaction(c=>cleanAccountIdentityCopies(c,owner)),/ACCOUNT_CLEANUP_NOT_PENDING/);
      await query("INSERT INTO user_access_policies(user_id,status) VALUES($1,'suspended')", [owner]);
      await assert.rejects(withTransaction(c=>cleanAccountIdentityCopies(c,owner)),/ACCOUNT_CLEANUP_NOT_PENDING/);
      assert.equal((await row('SELECT email FROM users WHERE id=$1',[owner])).email,email);
    });
    await query("UPDATE users SET lifecycle_status='closure_pending' WHERE id=$1", [owner]);
    const job = (await row("INSERT INTO account_lifecycle_jobs(user_id,kind) VALUES($1,'closure') RETURNING id", [owner])).id;
    await t.test('partial failure rolls back every cleanup step and stores only a fixed error code', async () => {
      await query(
        `CREATE FUNCTION fixture_cleanup_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
         IF NEW.action='account.identity.cleaned' THEN RAISE EXCEPTION 'private identity failure'; END IF; RETURN NEW; END $$;
         CREATE TRIGGER fixture_cleanup_failure BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fixture_cleanup_failure()`);
      assert.equal((await sweepAccountLifecycle(1)).failed,1);
      assert.equal((await row('SELECT email FROM enterprise_invitations WHERE id=$1',[invites[0]])).email,email);
      assert.equal((await row('SELECT count(*)::int n FROM sessions WHERE user_id=$1',[owner])).n,1);
      assert.equal((await row('SELECT last_error FROM account_lifecycle_jobs WHERE id=$1',[job])).last_error,'ACCOUNT_CLEANUP_FAILED');
      assert.equal((await row('SELECT lifecycle_status FROM users WHERE id=$1',[owner])).lifecycle_status,'closure_pending');
      await query('DROP TRIGGER fixture_cleanup_failure ON audit_logs; DROP FUNCTION fixture_cleanup_failure()');
      await query('UPDATE account_lifecycle_jobs SET available_at=now() WHERE id=$1',[job]);
    });
    await t.test('retry clears owned identity copies and invalidates invitation caches from another member', async () => {
      assert.equal((await sweepAccountLifecycle(1)).completed,1);
      const user = await row('SELECT * FROM users WHERE id=$1',[owner]);
      assert.equal(user.lifecycle_status,'closed'); assert.equal(user.display_name,'已注销用户');
      assert.equal(user.phone,null); assert.equal(user.password_hash,null); assert.notEqual(user.email,email);
      assert.equal((await row('SELECT count(*)::int n FROM sessions WHERE user_id=$1',[owner])).n,0);
      assert.equal((await row('SELECT count(*)::int n FROM registration_email_verification_codes WHERE subject_user_id=$1 OR subject_user_id IS NULL AND email=$2',[owner,email])).n,0);
      assert.equal((await row('SELECT count(*)::int n FROM registration_email_verification_codes WHERE subject_user_id=$1',[other])).n,1);
      for (const id of invites.slice(0,3)) {
        const invitation = await row('SELECT * FROM enterprise_invitations WHERE id=$1',[id]);
        assert.equal(invitation.email,null); assert.equal(invitation.token_secret,null); assert.ok(invitation.revoked_at);
      }
      const bill = await row('SELECT * FROM billing_invitations WHERE id=$1',[billing]);
      assert.ok(bill.email.endsWith('@account.invalid')); assert.ok(new Date(bill.expires_at).getTime()<=Date.now());
      assert.equal((await row('SELECT count(*)::int n FROM idempotency_records WHERE idempotency_key=$1',[ownCache.key])).n,0);
      for (const entry of [inviteCache,billingCache]) {
        const record = await row('SELECT * FROM idempotency_records WHERE idempotency_key=$1',[entry.key]);
        assert.equal(record.response_status,410); assert.ok(!JSON.stringify(record.response_body).includes(email));
        assert.ok(!JSON.stringify(record.response_body).includes('private-code'));
      }
      const details = (await row('SELECT details FROM audit_logs WHERE id=$1',[audit])).details;
      assert.deepEqual(details.before,{role:'member'}); assert.deepEqual(details.after,{status:'active'});
      assert.equal(details.email,undefined); assert.equal(details.actorEmail,undefined); assert.equal(details.business.email,email);
      const failure = await row('SELECT * FROM task_failure_logs WHERE id=$1',[diagnostics]);
      assert.ok(!failure.error_message.includes(email)); assert.deepEqual(failure.details,{stage:'submit'});
      const summary = await row("SELECT details FROM audit_logs WHERE resource_id=$1 AND action='account.identity.cleaned'",[owner]);
      assert.equal(summary.details.version,1); assert.equal(summary.details.counts.enterpriseInvitations,3);
      assert.ok(!JSON.stringify(summary).includes(email));
    });
    await t.test('late invitation response cannot resurrect recipient and invitation code in the cache', async () => {
      await idempotencyOnSend({idempotencyMeta:inviteCache,log:{error(){throw Error('unexpected persistence failure');}}} as any,
        {statusCode:200} as any,JSON.stringify({data:{id:invites[0],email,code:'late-private-code'}}));
      const record = await row('SELECT * FROM idempotency_records WHERE idempotency_key=$1',[inviteCache.key]);
      assert.equal(record.response_status,410); assert.ok(!JSON.stringify(record.response_body).includes('late-private-code'));
      await idempotencyOnSend({idempotencyMeta:ownCache,log:{error(){throw Error('unexpected persistence failure');}}} as any,
        {statusCode:200} as any,JSON.stringify({data:{email}}));
      assert.equal((await row('SELECT count(*)::int n FROM idempotency_records WHERE user_id=$1',[owner])).n,0);
    });
    await t.test('shared media, snapshots, likes, favorites, billing and other members survive unchanged', async () => {
      assert.equal((await row('SELECT count(*)::int n FROM resource_items WHERE id=ANY($1)',[resources])).n,3);
      assert.equal((await row('SELECT count(*)::int n FROM resource_item_sources WHERE user_id=$1',[owner])).n,3);
      for (const id of assets) assert.equal((await row('SELECT metadata FROM assets WHERE id=$1',[id])).metadata.businessContact,email);
      assert.ok(await row('SELECT id FROM video_materials WHERE id=$1',[material]));
      assert.ok(await row('SELECT id FROM selection_snapshots WHERE id=$1',[snapshot]));
      assert.equal((await row('SELECT product_snapshot FROM selection_snapshot_items WHERE snapshot_id=$1',[snapshot])).product_snapshot.businessContact,email);
      const generated = await row('SELECT status,output_asset_id,provider_result FROM generation_tasks WHERE id=$1',[task]);
      assert.equal(generated.status,'succeeded'); assert.equal(generated.output_asset_id,assets[2]);
      assert.deepEqual(generated.provider_result,{receipt:'preserve-provider-receipt'});
      assert.equal((await row('SELECT count(*)::int n FROM video_favorites WHERE user_id=$1',[owner])).n,1);
      assert.equal((await row('SELECT count(*)::int n FROM video_likes WHERE user_id=$1',[owner])).n,1);
      assert.equal((await row('SELECT owner_user_id FROM billing_accounts WHERE organization_id=$1',[org])).owner_user_id,other);
      assert.equal((await row('SELECT display_name FROM users WHERE id=$1',[other])).display_name,'Other Member');
      assert.equal((await row('SELECT count(*)::int n FROM sessions WHERE user_id=$1',[other])).n,1);
      assert.equal((await row('SELECT response_body FROM idempotency_records WHERE idempotency_key=$1',[keepCache.key])).response_body.data.title,email);
      assert.equal((await row('SELECT accepted_by,email FROM enterprise_invitations WHERE id=$1',[invites[3]])).accepted_by,other);
    });
    await t.test('duplicate closure work cannot touch a newly registered user with the same email', async () => {
      const replacement = randomUUID();
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[replacement,email,'New registration']);
      const fresh = (await row('INSERT INTO billing_invitations(email,token_hash,created_by) VALUES($1,$2,$3) RETURNING id',[email,randomUUID(),other])).id;
      await query("INSERT INTO account_lifecycle_jobs(user_id,kind) VALUES($1,'closure')",[owner]);
      await sweepAccountLifecycle(2);
      assert.equal((await row('SELECT email FROM billing_invitations WHERE id=$1',[fresh])).email,email);
      assert.equal((await row('SELECT lifecycle_status FROM users WHERE id=$1',[replacement])).lifecycle_status,'active');
      assert.equal((await row("SELECT count(*)::int n FROM audit_logs WHERE resource_id=$1 AND action='account.identity.cleaned'",[owner])).n,1);
    });
    await t.test('database-trigger diagnostics use the same code and identity redaction policy', async () => {
      for (const key of ['verificationCode','otp','phone','displayName']) {
        const result = await row('SELECT task_failure_safe_text($1) AS value',[key+'=private-value']);
        assert.ok(!result.value.includes('private-value'));
      }
    });
    await t.test('read-only preflight detects legacy closures without cleanup evidence', async () => {
      const legacy = randomUUID();
      await query("INSERT INTO users(id,email,display_name,lifecycle_status) VALUES($1::uuid,'closed-'||$1::text||'@account.invalid','已注销用户','closed')",[legacy]);
      const report = await inspectAccountLifecycle(getPool()!);
      assert.equal(report.counts.closedIdentityCleanupMissing,1);
      assert.ok(report.blockers.includes('closedIdentityCleanupMissing'));
      assert.equal(report.counts.identityLogRedactionReady,true);
      assert.equal((await row("SELECT count(*)::int n FROM audit_logs WHERE resource_id=$1 AND action='account.identity.cleaned'",[legacy])).n,0);
    });
  } finally { await dispose(); }
});
