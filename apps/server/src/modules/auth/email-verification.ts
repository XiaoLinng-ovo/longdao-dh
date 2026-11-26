import { randomInt } from 'node:crypto';
import type { PoolClient } from 'pg';
import nodemailer from 'nodemailer';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { resolveRegistrationInvitation } from './registration-invitation.js';
import { getPlatformSmtpConfig, smtpConfigurationIssues } from '../settings/smtp.js';
import { getEmailVerificationKeyStatus, hashEmailVerificationValue, matchesEmailVerificationHash } from './email-verification-keys.js';

export const REGISTRATION_CODE_PURPOSE = 'registration';
export type AccountCodePurpose = 'email_change' | 'password_change' | 'password_reset' | 'account_closure';
type AccountCodeContext = { purpose: AccountCodePurpose; userId: string | null; currentEmail: string };
const accountCodeLabels: Record<AccountCodePurpose, string> = {
  email_change: '绑定新邮箱', password_change: '修改密码', password_reset: '重置密码', account_closure: '注销账号',
};

const CODE_DIGITS = 6;
const DEFAULT_CODE_TTL_SECONDS = 10 * 60;
const DEFAULT_RESEND_SECONDS = 60;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_IP_WINDOW_SECONDS = 60 * 60;
const DEFAULT_IP_LIMIT = 20;

type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  from: string | { name: string; address: string };
  replyTo?: string;
  auth?: { user: string; pass: string };
};

export type IssueRegistrationEmailCodeResult =
  | { kind: 'sent'; expiresInSeconds: number; retryAfterSeconds: number }
  | { kind: 'already_registered' }
  | { kind: 'rate_limited'; retryAfterSeconds: number }
  | { kind: 'invitation_required' }
  | { kind: 'invalid_invitation' }
  | { kind: 'not_configured' };

export type RegistrationCodeVerificationResult =
  | { kind: 'valid'; invitationId: string | null }
  | { kind: 'missing' }
  | { kind: 'expired' }
  | { kind: 'invalid'; attemptsRemaining: number }
  | { kind: 'too_many_attempts' };

export class RegistrationEmailDeliveryError extends Error {
  constructor() {
    super('REGISTRATION_EMAIL_DELIVERY_FAILED');
    this.name = 'RegistrationEmailDeliveryError';
  }
}

function integerEnvironmentValue(name: string, fallback: number, minimum: number, maximum: number) {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
}

function registrationCodeTtlSeconds() {
  return integerEnvironmentValue('EMAIL_CODE_TTL_SECONDS', DEFAULT_CODE_TTL_SECONDS, 60, 60 * 60);
}

function registrationCodeResendSeconds() {
  return integerEnvironmentValue('EMAIL_CODE_RESEND_SECONDS', DEFAULT_RESEND_SECONDS, 10, 60 * 60);
}

function registrationCodeMaxAttempts() {
  return integerEnvironmentValue('EMAIL_CODE_MAX_ATTEMPTS', DEFAULT_MAX_ATTEMPTS, 1, 10);
}

function registrationCodeIpWindowSeconds() {
  return integerEnvironmentValue('EMAIL_CODE_IP_WINDOW_SECONDS', DEFAULT_IP_WINDOW_SECONDS, 60, 24 * 60 * 60);
}

function registrationCodeIpLimit() {
  return integerEnvironmentValue('EMAIL_CODE_IP_LIMIT', DEFAULT_IP_LIMIT, 1, 1000);
}

async function smtpConfig(): Promise<SmtpConfig | null> {
  const config = await getPlatformSmtpConfig();
  const host = config.host.trim();
  const user = config.username.trim();
  const pass = config.password.trim();
  const from = config.sender.trim() || user;
  if (smtpConfigurationIssues(config).length) return null;
  return { host, port: config.port, secure: config.secure, from: config.senderName ? { name: config.senderName, address: from } : from, replyTo: config.replyTo || undefined, auth: user && pass ? { user, pass } : undefined };
}

export function normalizeRegistrationEmail(email: string) {
  return email.trim().toLowerCase();
}

export function hasRegistrationVerificationSecret() {
  return getEmailVerificationKeyStatus().configured;
}

export async function registrationEmailVerificationConfigured() {
  return Boolean(hasRegistrationVerificationSecret() && await smtpConfig());
}

export function hashRegistrationVerificationCode(email: string, code: string) {
  return hashEmailVerificationValue(`${REGISTRATION_CODE_PURPOSE}:${normalizeRegistrationEmail(email)}:${code}`);
}

function generatedRegistrationCode() {
  return randomInt(0, 10 ** CODE_DIGITS).toString().padStart(CODE_DIGITS, '0');
}

export function hashAccountVerificationCode(email: string, code: string, context: AccountCodeContext) {
  return hashEmailVerificationValue(accountCodeValue(email, code, context));
}

function accountCodeValue(email: string, code: string, context: AccountCodeContext) {
  return JSON.stringify([context.purpose, context.userId, normalizeRegistrationEmail(context.currentEmail), normalizeRegistrationEmail(email), code]);
}

export async function issueAccountEmailCode(email: string, requestIp: string | null, context: AccountCodeContext) {
  const config = await smtpConfig();
  if (!config || !hasRegistrationVerificationSecret()) return { kind: 'not_configured' as const };
  const normalizedEmail = normalizeRegistrationEmail(email);
  const code = generatedRegistrationCode();
  const ttlSeconds = registrationCodeTtlSeconds();
  const retryAfterSeconds = registrationCodeResendSeconds();
  const issuance = await withTransaction(async client => {
    if (context.userId) {
      // Serialize issuance with security changes before locking any code rows.
      const user = await client.query<{email:string}>("SELECT email FROM users WHERE id=$1 AND lifecycle_status='active' FOR UPDATE", [context.userId]);
      if (!user.rows[0] || normalizeRegistrationEmail(user.rows[0].email) !== normalizeRegistrationEmail(context.currentEmail)) return { kind: 'account_changed' as const };
    }
    if (requestIp) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`registration-email-ip:${requestIp}`]);
      const usage = await client.query<{ count: number }>(`SELECT count(*)::int AS count FROM registration_email_verification_codes
        WHERE request_ip=$1 AND sent_at>now()-make_interval(secs=>$2)`, [requestIp, registrationCodeIpWindowSeconds()]);
      if (usage.rows[0].count >= registrationCodeIpLimit()) return { kind: 'rate_limited' as const, retryAfterSeconds: registrationCodeIpWindowSeconds() };
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`account-email:${normalizedEmail}`]);
    if (context.userId) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`account-email-user:${context.userId}`]);
    const previous = await client.query<{ sentAt: Date }>(`SELECT max(sent_at) AS "sentAt" FROM registration_email_verification_codes
      WHERE (email=$1 AND purpose=$2) OR (subject_user_id=$3 AND purpose=$2)`, [normalizedEmail, context.purpose, context.userId]);
    const elapsed = previous.rows[0].sentAt ? Date.now()-new Date(previous.rows[0].sentAt).getTime() : Infinity;
    if (elapsed < retryAfterSeconds*1000) return { kind: 'rate_limited' as const, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds-elapsed/1000)) };
    await client.query(`UPDATE registration_email_verification_codes SET consumed_at=now()
      WHERE purpose=$2 AND consumed_at IS NULL AND ((subject_user_id=$3) OR (email=$1 AND subject_user_id IS NOT DISTINCT FROM $3::uuid))`, [normalizedEmail, context.purpose, context.userId]);
    const inserted = await client.query<{id:string}>(`INSERT INTO registration_email_verification_codes
      (email,purpose,code_hash,expires_at,request_ip,subject_user_id,source_email) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [normalizedEmail, context.purpose, hashAccountVerificationCode(normalizedEmail, code, context), new Date(Date.now()+ttlSeconds*1000), requestIp, context.userId, normalizeRegistrationEmail(context.currentEmail)]);
    return { kind: 'ready' as const, id: inserted.rows[0].id };
  });
  if (issuance.kind !== 'ready') return issuance;
  // Unknown recipients receive the same throttling and response, but no email.
  if (context.userId) {
    try {
      const transport = nodemailer.createTransport({ ...config, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 20_000 });
      await transport.sendMail({ from: config.from, replyTo: config.replyTo, to: normalizedEmail,
        subject: `龙道智能带货平台${accountCodeLabels[context.purpose]}验证码`,
        text: `你正在${accountCodeLabels[context.purpose]}，验证码是 ${code}，${Math.ceil(ttlSeconds/60)} 分钟内有效。请勿将验证码告知他人。如非本人操作，请忽略此邮件。` });
    } catch {
      await query('UPDATE registration_email_verification_codes SET consumed_at=now() WHERE id=$1', [issuance.id]);
      throw new RegistrationEmailDeliveryError();
    }
  }
  return { kind: 'sent' as const, expiresInSeconds: ttlSeconds, retryAfterSeconds };
}

export async function notifyEmailChanged(oldEmail: string) {
  const config = await smtpConfig();
  if (!config) throw new Error('EMAIL_SERVICE_NOT_CONFIGURED');
  const transport = nodemailer.createTransport({ ...config, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 20_000 });
  await transport.sendMail({ from: config.from, replyTo: config.replyTo, to: oldEmail,
    subject: '龙道智能带货平台账户邮箱已变更', text: '你的账户绑定邮箱刚刚发生变更。如非本人操作，请立即联系平台管理员处理。' });
}

export class AccountNotificationError extends Error {
  constructor(public readonly uncertain: boolean) { super(uncertain ? 'ACCOUNT_NOTIFICATION_UNKNOWN' : 'ACCOUNT_NOTIFICATION_FAILED'); }
}

export async function notifyAccountLifecycle(email: string, subject: string, text: string, messageId?: string) {
  let config: SmtpConfig | null;
  let transport: ReturnType<typeof nodemailer.createTransport>;
  try {
    config = await smtpConfig();
    if (!config) throw new Error('EMAIL_SERVICE_NOT_CONFIGURED');
    transport = nodemailer.createTransport({...config,connectionTimeout:15000,greetingTimeout:15000,socketTimeout:20000});
  } catch { throw new AccountNotificationError(false); }
  try {
    await transport.sendMail({from:config.from,replyTo:config.replyTo,to:email,subject:'龙道智能带货平台'+subject,text,messageId});
  } catch (error) {
    const responseCode = error && typeof error === 'object' && 'responseCode' in error ? Number(error.responseCode) : 0;
    // A transport timeout after DATA does not prove rejection. Do not automatically resend it.
    throw new AccountNotificationError(!(responseCode >= 400 && responseCode <= 599));
  }
}

async function sendRegistrationCodeEmail(config: SmtpConfig, email: string, code: string, expiresInSeconds: number) {
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.auth,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
  });
  const expiresInMinutes = Math.ceil(expiresInSeconds / 60);
  await transporter.sendMail({
    from: config.from,
    to: email,
    replyTo: config.replyTo,
    subject: '龙道智能带货平台注册验证码',
    text: `你的注册验证码是 ${code}，${expiresInMinutes} 分钟内有效。请勿将验证码告知他人。`,
    html: `<p>你的注册验证码是：</p><p style="font-size:28px;font-weight:700">${code}</p><p>验证码 ${expiresInMinutes} 分钟内有效，请勿告知他人。</p>`,
  });
}

export async function issueRegistrationEmailCode(
  email: string,
  requestIp: string | null,
  invitationCode: string,
  allowPasswordlessAccount = false,
): Promise<IssueRegistrationEmailCodeResult> {
  const config = await smtpConfig();
  if (!config || !hasRegistrationVerificationSecret()) return { kind: 'not_configured' };

  const normalizedEmail = normalizeRegistrationEmail(email);
  const code = generatedRegistrationCode();
  const codeHash = hashRegistrationVerificationCode(normalizedEmail, code);
  const ttlSeconds = registrationCodeTtlSeconds();
  const resendSeconds = registrationCodeResendSeconds();
  const ipWindowSeconds = registrationCodeIpWindowSeconds();
  const ipLimit = registrationCodeIpLimit();
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

  const issuance = await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`registration-email:${normalizedEmail}`]);

    const existingUser = await client.query<{passwordHash:string|null}>('SELECT password_hash AS "passwordHash" FROM users WHERE lower(email) = lower($1) LIMIT 1', [normalizedEmail]);
    if (existingUser.rowCount && (!allowPasswordlessAccount || existingUser.rows[0].passwordHash)) return { kind: 'already_registered' as const };

    const invitation = await resolveRegistrationInvitation(client, normalizedEmail, invitationCode);
    if (invitation.kind === 'required') return { kind: 'invitation_required' as const };
    if (invitation.kind === 'invalid') return { kind: 'invalid_invitation' as const };

    if (requestIp) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`registration-email-ip:${requestIp}`]);
      const ipUsage = await client.query<{ count: number; oldestSentAt: Date | null }>(
        `SELECT count(*)::int AS count, min(sent_at) AS "oldestSentAt"
           FROM registration_email_verification_codes
          WHERE request_ip = $1
            AND sent_at > now() - make_interval(secs => $2)`,
        [requestIp, ipWindowSeconds],
      );
      const usage = ipUsage.rows[0];
      if (usage.count >= ipLimit) {
        const remainingMs = usage.oldestSentAt
          ? Math.max(1000, new Date(usage.oldestSentAt).getTime() + ipWindowSeconds * 1000 - Date.now())
          : ipWindowSeconds * 1000;
        return { kind: 'rate_limited' as const, retryAfterSeconds: Math.ceil(remainingMs / 1000) };
      }
    }

    const previous = await client.query<{ sentAt: Date }>(
      `SELECT sent_at AS "sentAt"
         FROM registration_email_verification_codes
        WHERE email = $1 AND purpose = $2
        ORDER BY created_at DESC
        LIMIT 1`,
      [normalizedEmail, REGISTRATION_CODE_PURPOSE],
    );
    if (previous.rows[0]) {
      const elapsedMs = Math.max(0, Date.now() - new Date(previous.rows[0].sentAt).getTime());
      if (elapsedMs < resendSeconds * 1000) {
        return {
          kind: 'rate_limited' as const,
          retryAfterSeconds: Math.max(1, Math.ceil((resendSeconds * 1000 - elapsedMs) / 1000)),
        };
      }
    }

    await client.query(
      `UPDATE registration_email_verification_codes
          SET consumed_at = now()
        WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL`,
      [normalizedEmail, REGISTRATION_CODE_PURPOSE],
    );
    const inserted = await client.query<{ id: string; expiresAt: Date }>(
      `INSERT INTO registration_email_verification_codes
        (email, purpose, code_hash, expires_at, request_ip, invitation_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, expires_at AS "expiresAt"`,
      [
        normalizedEmail,
        REGISTRATION_CODE_PURPOSE,
        codeHash,
        expiresAt,
        requestIp,
        invitation.kind === 'valid' ? invitation.id : null,
      ],
    );
    return { kind: 'ready' as const, id: inserted.rows[0].id };
  });

  if (issuance.kind !== 'ready') return issuance;

  try {
    await sendRegistrationCodeEmail(config, normalizedEmail, code, ttlSeconds);
  } catch {
    await query('DELETE FROM registration_email_verification_codes WHERE id = $1 AND consumed_at IS NULL', [issuance.id])
      .catch(() => undefined);
    throw new RegistrationEmailDeliveryError();
  }

  return { kind: 'sent', expiresInSeconds: ttlSeconds, retryAfterSeconds: resendSeconds };
}

export async function verifyRegistrationEmailCode(
  client: PoolClient,
  email: string,
  code: string,
  context?: AccountCodeContext,
): Promise<RegistrationCodeVerificationResult> {
  const normalizedEmail = normalizeRegistrationEmail(email);
  const selected = await client.query<{
    id: string;
    codeHash: string;
    expiresAt: Date;
    attempts: number;
    invitationId: string | null;
  }>(
    `SELECT id, code_hash AS "codeHash", expires_at AS "expiresAt", attempts, invitation_id AS "invitationId"
       FROM registration_email_verification_codes
      WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL
        AND subject_user_id IS NOT DISTINCT FROM $3::uuid
        AND source_email IS NOT DISTINCT FROM $4::text
      ORDER BY created_at DESC
      LIMIT 1
      FOR UPDATE`,
    [normalizedEmail, context?.purpose ?? REGISTRATION_CODE_PURPOSE, context?.userId ?? null, context ? normalizeRegistrationEmail(context.currentEmail) : null],
  );
  const record = selected.rows[0];
  if (!record) return { kind: 'missing' };

  const maxAttempts = registrationCodeMaxAttempts();
  if (record.attempts >= maxAttempts) {
    await client.query('UPDATE registration_email_verification_codes SET consumed_at = now() WHERE id = $1', [record.id]);
    return { kind: 'too_many_attempts' };
  }
  if (new Date(record.expiresAt).getTime() <= Date.now()) {
    await client.query('UPDATE registration_email_verification_codes SET consumed_at = now() WHERE id = $1', [record.id]);
    return { kind: 'expired' };
  }

  const value = context ? accountCodeValue(normalizedEmail, code, context) : `${REGISTRATION_CODE_PURPOSE}:${normalizeRegistrationEmail(email)}:${code}`;
  if (!matchesEmailVerificationHash(record.codeHash, value, record.expiresAt)) {
    const attempts = record.attempts + 1;
    await client.query(
      `UPDATE registration_email_verification_codes
          SET attempts = $2::integer,
              consumed_at = CASE WHEN $2::integer >= $3::integer THEN now() ELSE consumed_at END
        WHERE id = $1`,
      [record.id, attempts, maxAttempts],
    );
    return attempts >= maxAttempts
      ? { kind: 'too_many_attempts' }
      : { kind: 'invalid', attemptsRemaining: maxAttempts - attempts };
  }

  await client.query('UPDATE registration_email_verification_codes SET consumed_at = now() WHERE id = $1', [record.id]);
  return { kind: 'valid', invitationId: record.invitationId };
}
