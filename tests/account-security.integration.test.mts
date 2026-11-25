import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock, test } from 'node:test';
import nodemailer from 'nodemailer';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { hashPassword, verifyPassword } from '../apps/server/src/infrastructure/password.ts';
import { hashAccountVerificationCode } from '../apps/server/src/modules/auth/email-verification.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('account information and email-verified security changes', {skip:!process.env.DATABASE_URL,timeout:90000}, async t => {
  const dispose = await billingTestDatabase();
  const app = buildApp(); app.log.level = 'silent';
  const environment = {...process.env};
  Object.assign(process.env,{SMTP_HOST:'smtp.fixture.invalid',SMTP_FROM:'no-reply@fixture.invalid',SMTP_USER:'',SMTP_PASS:'',EMAIL_VERIFICATION_SECRET:'account-integration-secret',EMAIL_CODE_IP_LIMIT:'1000'});
  const mail: Array<{to:string;text:string}> = [];
  const transport = mock.method(nodemailer,'createTransport',() => ({sendMail:async (message:any) => {mail.push(message);return {messageId:'fixture'};}}));
  const id=randomUUID(),otherId=randomUUID(),organization=randomUUID(),workspace=randomUUID();
  let email='account@fixture.invalid',password='Original-password-123',token='';
  const request = async (method:'GET'|'POST'|'PUT',path:string,body?:unknown,status=200,headers:Record<string,string>={authorization:`Bearer ${token}`}) => {
    const response=await app.inject({method,url:`/api/auth/${path}`,payload:body,headers,remoteAddress:'192.0.2.44'});
    assert.equal(response.statusCode,status,response.body);return response;
  };
  const code = () => {const value=mail.at(-1)?.text.match(/\b[0-9]{6}\b/)?.[0];assert.ok(value);return value;};
  const ageCodes = () => query("UPDATE registration_email_verification_codes SET sent_at=now()-interval '2 minutes'");
  const seed = async (purpose:'email_change'|'password_change'|'password_reset',recipient=email,actor=id,source=email) => {
    const verificationCode='123456';
    await query('UPDATE registration_email_verification_codes SET consumed_at=now() WHERE subject_user_id=$1 AND purpose=$2',[actor,purpose]);
    const row=await query(`INSERT INTO registration_email_verification_codes(email,purpose,code_hash,expires_at,subject_user_id,source_email)
      VALUES($1,$2,$3,now()+interval '10 minutes',$4,$5) RETURNING id`,[recipient,purpose,hashAccountVerificationCode(recipient,verificationCode,{purpose,userId:actor,currentEmail:source}),actor,source]);
    return {verificationCode,id:row!.rows[0].id};
  };
  try {
    await query("INSERT INTO organizations(id,name) VALUES($1,'Account security fixture')",[organization]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Account fixture')",[workspace,organization]);
    await query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4),($5,$6,$7,$4)',[id,email,'Account fixture',await hashPassword(password),otherId,'other@fixture.invalid','Other fixture']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$3,'tenant_admin'),($2,$3,'brand_operator')",[id,otherId,workspace]);
    token=(await createSession(id,workspace)).token;

    await t.test('requires authentication, strict cookie CSRF, and edits only nickname and phone',async () => {
      await request('GET','account',undefined,401,{});
      const data=(await request('GET','account')).json().data;
      assert.equal(data.email,email);assert.ok(data.passwordMinLength>=12);assert.equal(data.passwordHash,undefined);
      assert.equal((await request('GET','account')).headers['cache-control'],'no-store');
      const cookie={cookie:`ld_session=${token}; ld_csrf=fixture`,origin:'http://localhost:5173'};
      await request('PUT','account',{displayName:'Updated',phone:'+86 138 0013 8000'},403,cookie);
      const updated=(await request('PUT','account',{displayName:'Updated',phone:'+86 138 0013 8000',email:'bypass@fixture.invalid'},200,{...cookie,'x-csrf-token':'fixture'})).json().data;
      assert.equal(updated.displayName,'Updated');assert.equal(updated.phone,'+86 138 0013 8000');assert.equal(updated.email,email);
      await request('PUT','account',{displayName:'   ',phone:''},400);
      await request('PUT','account',{displayName:'Updated',phone:'not a phone'},400);
      await request('PUT','password',{currentPassword:password,newPassword:'Bypass-password-123'},400);
    });
    await t.test('updates each profile field independently and rejects empty or invalid changes',async () => {
      const before=(await request('GET','account')).json().data;
      const renamed=(await request('PUT','account',{displayName:'Nickname only'})).json().data;
      assert.equal(renamed.displayName,'Nickname only');assert.equal(renamed.phone,before.phone);
      const phoneUpdated=(await request('PUT','account',{phone:'13800138000'})).json().data;
      assert.equal(phoneUpdated.displayName,'Nickname only');assert.equal(phoneUpdated.phone,'13800138000');
      const cleared=(await request('PUT','account',{phone:''})).json().data;
      assert.equal(cleared.displayName,'Nickname only');assert.equal(cleared.phone,null);
      await request('PUT','account',{},400);
      await request('PUT','account',{email:'bypass@fixture.invalid'},400);
      await request('PUT','account',{displayName:'   '},400);
      await request('PUT','account',{phone:'not a phone'},400);

      const current=(await request('GET','account')).json().data;
      assert.equal(current.displayName,'Nickname only');assert.equal(current.phone,null);assert.equal(current.email,email);
    });
    await t.test('sends only to new email, stores no plaintext, and throttles by actor and target',async () => {
      await request('POST','email/email-code',{email},400);
      await request('POST','email/email-code',{email:'other@fixture.invalid'},409);
      await request('POST','email/email-code',{email:'new@fixture.invalid'});
      assert.equal(mail.at(-1)?.to,'new@fixture.invalid');
      const sentCode=code();
      const stored=(await query("SELECT code_hash,subject_user_id,source_email FROM registration_email_verification_codes WHERE purpose='email_change' AND subject_user_id=$1",[id]))!.rows[0];
      assert.notEqual(stored.code_hash,sentCode);assert.equal(stored.subject_user_id,id);assert.equal(stored.source_email,email);
      await request('POST','email/email-code',{email:'new@fixture.invalid'},429);
      await request('POST','email/email-code',{email:'alternate@fixture.invalid'},429);
      await request('PUT','password',{verificationCode:sentCode,newPassword:'Replacement-password-123'},400);
      const changed=(await request('PUT','email',{email:'new@fixture.invalid',verificationCode:sentCode,currentPassword:password})).json().data;
      assert.equal(changed.profile.email,'new@fixture.invalid');assert.equal(mail.at(-1)?.to,email);
      email='new@fixture.invalid';
      await request('PUT','email',{email,verificationCode:sentCode,currentPassword:password},409);
    });
    await t.test('rejects expired, wrong, exhausted, foreign-user, and stale-mailbox codes',async () => {
      let seeded=await seed('password_change');
      await query("UPDATE registration_email_verification_codes SET expires_at=now()-interval '1 second' WHERE id=$1",[seeded.id]);
      await request('PUT','password',{verificationCode:seeded.verificationCode,newPassword:'Replacement-password-123'},400);
      seeded=await seed('password_change');
      for(let attempt=0;attempt<5;attempt++) await request('PUT','password',{verificationCode:'000000',newPassword:'Replacement-password-123'},400);
      assert.equal((await query('SELECT attempts,consumed_at FROM registration_email_verification_codes WHERE id=$1',[seeded.id]))!.rows[0].attempts,5);
      await request('PUT','password',{verificationCode:seeded.verificationCode,newPassword:'Replacement-password-123'},400);
      await seed('password_change',email,otherId,email);
      await request('PUT','password',{verificationCode:'123456',newPassword:'Replacement-password-123'},400);
      await seed('password_change',email,id,'old-mailbox@fixture.invalid');
      await request('PUT','password',{verificationCode:'123456',newPassword:'Replacement-password-123'},400);
    });
    await t.test('requires current password plus new email code and consumes failed-security code',async () => {
      const seeded=await seed('email_change','third@fixture.invalid');
      await request('PUT','email',{email:'third@fixture.invalid',verificationCode:seeded.verificationCode,currentPassword:'wrong'},400);
      await request('PUT','email',{email:'third@fixture.invalid',verificationCode:seeded.verificationCode,currentPassword:password},400);
      assert.equal((await request('GET','account')).json().data.email,email);
    });
    await t.test('password change verifies bound email, is one-use, and revokes other sessions',async () => {
      await ageCodes();
      const otherSession=(await createSession(id,workspace)).token;
      await request('POST','password/email-code',{});
      assert.equal(mail.at(-1)?.to,email);const verificationCode=code();
      await request('PUT','password',{verificationCode,newPassword:'short'},400);
      password='Replacement-password-123';
      const results=await Promise.all([0,1].map(() => app.inject({method:'PUT',url:'/api/auth/password',payload:{verificationCode,newPassword:password},headers:{authorization:`Bearer ${token}`}})));
      assert.deepEqual(results.map(result=>result.statusCode).sort(),[200,400]);
      assert.ok(await verifyPassword(password,(await query('SELECT password_hash FROM users WHERE id=$1',[id]))!.rows[0].password_hash));
      await request('GET','account',undefined,401,{authorization:`Bearer ${otherSession}`});
      await request('GET','account');
    });
    await t.test('forgot password hides unknown accounts, separates purposes, and revokes all sessions',async () => {
      const count=mail.length;
      const unknown=(await request('POST','forgot-password/email-code',{email:'unknown@fixture.invalid'},200,{})).json().data;
      assert.equal(mail.length,count);
      const known=(await request('POST','forgot-password/email-code',{email},200,{})).json().data;
      assert.deepEqual(unknown,known);assert.equal(mail.at(-1)?.to,email);const verificationCode=code();
      await request('PUT','password',{verificationCode,newPassword:'Recovery-password-123'},400);
      await request('POST','forgot-password',{email:'unknown@fixture.invalid',verificationCode,newPassword:'Recovery-password-123'},400,{});
      await request('POST','forgot-password',{email,verificationCode,newPassword:'Recovery-password-123'},200,{});
      await request('GET','account',undefined,401);
      await request('POST','forgot-password',{email,verificationCode,newPassword:'Recovery-password-123'},400,{});
      assert.ok(await verifyPassword('Recovery-password-123',(await query('SELECT password_hash FROM users WHERE id=$1',[id]))!.rows[0].password_hash));
    });
    await t.test('mail transport failure produces a generic recovery response and unusable code',async () => {
      await ageCodes();
      transport.mock.mockImplementation(() => ({sendMail:async () => {throw new Error('fixture transport failure');}}) as any);
      await request('POST','forgot-password/email-code',{email},200,{});
      assert.equal((await query("SELECT count(*)::int AS count FROM registration_email_verification_codes WHERE subject_user_id=$1 AND purpose='password_reset' AND consumed_at IS NULL",[id]))!.rows[0].count,0);
    });
  } finally {
    transport.mock.restore();
    for(const name of ['SMTP_HOST','SMTP_FROM','SMTP_USER','SMTP_PASS','EMAIL_VERIFICATION_SECRET','EMAIL_CODE_IP_LIMIT']) {
      if(environment[name]===undefined) delete process.env[name];else process.env[name]=environment[name];
    }
    await app.close();await dispose();
  }
});
