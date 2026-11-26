import nodemailer from 'nodemailer';
import { createHash } from 'node:crypto';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { audit } from '../../infrastructure/http.js';
import { decryptSecret, encryptSecret } from './secrets.js';

export type SmtpSettings = { host: string; port: number; secure: boolean; username: string; sender: string; senderName: string; replyTo: string; password: string };
type SmtpRow = Omit<SmtpSettings, 'password'> & { passwordCiphertext: string; passwordIv: string; passwordAuthTag: string; updatedAt: Date };
const selectSql = 'SELECT host,port,secure,username,sender,sender_name AS "senderName",reply_to AS "replyTo",password_ciphertext AS "passwordCiphertext",password_iv AS "passwordIv",password_auth_tag AS "passwordAuthTag",updated_at AS "updatedAt" FROM platform_smtp_settings WHERE id=1';
type CheckKind = 'connection' | 'test_email';
type CheckResult = { status: 'passed' | 'failed'; checkedAt: string; errorCode: string | null };

export function smtpConfigurationIssues(config: SmtpSettings) {
  const issues: string[] = [];
  if (!config.host.trim()) issues.push('SMTP_HOST_MISSING');
  if (!(config.sender.trim() || config.username.trim())) issues.push('SMTP_SENDER_MISSING');
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) issues.push('SMTP_PORT_INVALID');
  if (Boolean(config.username.trim()) !== Boolean(config.password.trim())) issues.push('SMTP_CREDENTIALS_INCOMPLETE');
  return issues;
}

function environmentConfig(): SmtpSettings {
  return { host: process.env.SMTP_HOST?.trim() ?? '', port: Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true' || process.env.SMTP_PORT === '465',
    username: process.env.SMTP_USER?.trim() ?? '', sender: process.env.SMTP_FROM?.trim() || process.env.SMTP_USER?.trim() || '',
    senderName: process.env.SMTP_FROM_NAME?.trim() ?? '', replyTo: process.env.SMTP_REPLY_TO?.trim() ?? '', password: process.env.SMTP_PASS?.trim() ?? '' };
}

async function getRow() {
  return (await query<SmtpRow>(selectSql))?.rows[0];
}

function configFromRow(row?: SmtpRow): SmtpSettings {
  if (!row) return environmentConfig();
  return { host: row.host, port: row.port, secure: row.secure, username: row.username, sender: row.sender,
    senderName: row.senderName, replyTo: row.replyTo, password: row.passwordCiphertext
      ? decryptSecret({ ciphertext: row.passwordCiphertext, iv: row.passwordIv, authTag: row.passwordAuthTag }) : '' };
}

export async function getPlatformSmtpConfig(): Promise<SmtpSettings> {
  return configFromRow(await getRow());
}

function configurationHash(config: SmtpSettings, row?: SmtpRow) {
  return createHash('sha256').update(JSON.stringify([row ? 'settings' : 'environment', row?.updatedAt, config])).digest('hex');
}

async function diagnosticsAvailable() {
  return Boolean((await query("SELECT to_regclass('commerce.platform_smtp_diagnostics') IS NOT NULL AS ready"))?.rows[0].ready);
}

async function checksFor(hash: string) {
  const available = await diagnosticsAvailable();
  const rows = available ? (await query<{ kind: CheckKind; status: 'passed' | 'failed'; checkedAt: Date; errorCode: string | null }>(
    'SELECT kind,status,checked_at AS "checkedAt",error_code AS "errorCode" FROM platform_smtp_diagnostics WHERE configuration_hash=$1', [hash]))?.rows ?? [] : [];
  const result: { available: boolean; connection: CheckResult | null; testEmail: CheckResult | null } = { available, connection: null, testEmail: null };
  for (const row of rows) result[row.kind === 'connection' ? 'connection' : 'testEmail'] = { status: row.status, checkedAt: row.checkedAt.toISOString(), errorCode: row.errorCode };
  return result;
}

export async function getPlatformSmtpStatus() {
  const row = await getRow();
  const config = row ?? environmentConfig();
  const configured = row ? Boolean(row.passwordCiphertext) : Boolean(environmentConfig().password);
  let effective: SmtpSettings;
  let readable = true;
  try { effective = configFromRow(row); } catch { effective = { ...config, password: '' }; readable = false; }
  const issues = readable ? smtpConfigurationIssues(effective) : ['SMTP_PASSWORD_UNREADABLE'];
  return { host: config.host, port: config.port, secure: config.secure, username: config.username,
    sender: config.sender, senderName: config.senderName, replyTo: config.replyTo,
    password: { configured, masked: configured ? '********' : '' }, source: row ? 'settings' as const : 'environment' as const,
    configuration: { complete: issues.length === 0, passwordReadable: readable, issues },
    checks: await checksFor(configurationHash(effective, row)) };
}

export async function savePlatformSmtpConfig(input: Omit<SmtpSettings, 'password' | 'senderName'> & { password?: string; senderName?: string }, actorUserId: string, requestId: string, workspaceId: string | null) {
  await withTransaction(async (client) => {
    const secret = input.password?.trim();
    // The environment secret is carried over only on the first database insert.
    const insertSecret = secret || environmentConfig().password;
    const encrypted = insertSecret ? encryptSecret(insertSecret) : null;
    const env = environmentConfig();
    await client.query(
      `INSERT INTO platform_smtp_settings(id,host,port,secure,username,sender,reply_to,password_ciphertext,password_iv,password_auth_tag,password_masked,updated_by,sender_name)
       VALUES(1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$13)
       ON CONFLICT(id) DO UPDATE SET
         host=COALESCE(NULLIF($14,''),platform_smtp_settings.host),port=EXCLUDED.port,secure=EXCLUDED.secure,
         username=COALESCE(NULLIF($15,''),platform_smtp_settings.username),
         sender=COALESCE(NULLIF($16,''),platform_smtp_settings.sender),
         reply_to=COALESCE(NULLIF($17,''),platform_smtp_settings.reply_to),
         sender_name=COALESCE(NULLIF($18,''),platform_smtp_settings.sender_name),
         password_ciphertext=CASE WHEN $12 THEN EXCLUDED.password_ciphertext ELSE platform_smtp_settings.password_ciphertext END,
         password_iv=CASE WHEN $12 THEN EXCLUDED.password_iv ELSE platform_smtp_settings.password_iv END,
         password_auth_tag=CASE WHEN $12 THEN EXCLUDED.password_auth_tag ELSE platform_smtp_settings.password_auth_tag END,
         password_masked=CASE WHEN $12 THEN EXCLUDED.password_masked ELSE platform_smtp_settings.password_masked END,
         updated_by=EXCLUDED.updated_by,updated_at=now() RETURNING id`,
      [input.host.trim() || env.host, input.port, input.secure, input.username.trim() || env.username,
        input.sender.trim() || env.sender, input.replyTo.trim() || env.replyTo,
        encrypted?.ciphertext ?? '', encrypted?.iv ?? '', encrypted?.authTag ?? '', insertSecret ? '********' : '', actorUserId, Boolean(secret),
        input.senderName?.trim() || env.senderName, input.host.trim(), input.username.trim(), input.sender.trim(), input.replyTo.trim(), input.senderName?.trim() ?? ''],
    );
    // This platform-wide singleton has no UUID resource identifier.
    await audit(client, workspaceId, actorUserId, 'settings.smtp.update', 'platform_smtp_settings', null, requestId);
  });
}

function createTransport(config: SmtpSettings) {
  if (smtpConfigurationIssues(config).length) throw new Error('SMTP_NOT_CONFIGURED');
  return nodemailer.createTransport({ host: config.host, port: config.port, secure: config.secure,
    auth: config.username ? { user: config.username, pass: config.password } : undefined,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000 });
}

export class SmtpCheckError extends Error {
  constructor(readonly code: 'SMTP_VERIFY_FAILED' | 'SMTP_TEST_FAILED' | 'SMTP_DIAGNOSTICS_REQUIRED' | 'SMTP_RESULT_UNRECORDED') { super(code); }
}

async function runSmtpCheck(kind: CheckKind, to?: string) {
  if (!await diagnosticsAvailable()) throw new SmtpCheckError('SMTP_DIAGNOSTICS_REQUIRED');
  const row = await getRow();
  const checkedAt = new Date();
  let config: SmtpSettings;
  try { config = configFromRow(row); } catch { throw new SmtpCheckError(kind === 'connection' ? 'SMTP_VERIFY_FAILED' : 'SMTP_TEST_FAILED'); }
  const hash = configurationHash(config, row);
  let passed = false;
  try {
    const transport = createTransport(config);
    try {
      if (kind === 'connection') await transport.verify();
      else await transport.sendMail({ from: config.senderName ? { name: config.senderName, address: config.sender || config.username } : config.sender || config.username,
        to, replyTo: config.replyTo || undefined, subject: '龙道智能带货平台 SMTP 测试邮件', text: 'SMTP 邮件配置测试成功。' });
      passed = true;
    } finally { transport.close(); }
  } catch { /* Transport errors can contain credentials; only persist a fixed code. */ }
  const errorCode = kind === 'connection' ? 'SMTP_VERIFY_FAILED' : 'SMTP_TEST_FAILED';
  try {
    await query(
      'INSERT INTO platform_smtp_diagnostics(kind,configuration_hash,status,checked_at,error_code) VALUES($1,$2,$3,$4,$5) ON CONFLICT(kind) DO UPDATE SET configuration_hash=EXCLUDED.configuration_hash,status=EXCLUDED.status,checked_at=EXCLUDED.checked_at,error_code=EXCLUDED.error_code WHERE platform_smtp_diagnostics.checked_at<=EXCLUDED.checked_at',
      [kind, hash, passed ? 'passed' : 'failed', checkedAt, passed ? null : errorCode]);
  } catch { throw new SmtpCheckError(passed ? 'SMTP_RESULT_UNRECORDED' : errorCode); }
  if (!passed) throw new SmtpCheckError(errorCode);
  try { return (await getPlatformSmtpStatus()).checks; }
  catch { throw new SmtpCheckError('SMTP_RESULT_UNRECORDED'); }
}

export async function verifySmtpConnection() { return runSmtpCheck('connection'); }

export async function sendSmtpTestEmail(to: string) { return runSmtpCheck('test_email', to); }
