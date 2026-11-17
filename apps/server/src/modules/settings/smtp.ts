import nodemailer from 'nodemailer';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { audit } from '../../infrastructure/http.js';
import { decryptSecret, encryptSecret } from './secrets.js';

export type SmtpSettings = { host: string; port: number; secure: boolean; username: string; sender: string; senderName: string; replyTo: string; password: string };
type SmtpRow = Omit<SmtpSettings, 'password'> & { passwordCiphertext: string; passwordIv: string; passwordAuthTag: string };
const selectSql = 'SELECT host,port,secure,username,sender,sender_name AS "senderName",reply_to AS "replyTo",password_ciphertext AS "passwordCiphertext",password_iv AS "passwordIv",password_auth_tag AS "passwordAuthTag" FROM platform_smtp_settings WHERE id=1';

function environmentConfig(): SmtpSettings {
  return { host: process.env.SMTP_HOST?.trim() ?? '', port: Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true' || process.env.SMTP_PORT === '465',
    username: process.env.SMTP_USER?.trim() ?? '', sender: process.env.SMTP_FROM?.trim() || process.env.SMTP_USER?.trim() || '',
    senderName: process.env.SMTP_FROM_NAME?.trim() ?? '', replyTo: process.env.SMTP_REPLY_TO?.trim() ?? '', password: process.env.SMTP_PASS?.trim() ?? '' };
}

async function getRow() {
  return (await query<SmtpRow>(selectSql))?.rows[0];
}

export async function getPlatformSmtpConfig(): Promise<SmtpSettings> {
  const row = await getRow();
  if (!row) return environmentConfig();
  return { host: row.host, port: row.port, secure: row.secure, username: row.username, sender: row.sender,
    senderName: row.senderName, replyTo: row.replyTo, password: row.passwordCiphertext
      ? decryptSecret({ ciphertext: row.passwordCiphertext, iv: row.passwordIv, authTag: row.passwordAuthTag }) : '' };
}

export async function getPlatformSmtpStatus() {
  const row = await getRow();
  const config = row ?? environmentConfig();
  const configured = row ? Boolean(row.passwordCiphertext) : Boolean(environmentConfig().password);
  return { host: config.host, port: config.port, secure: config.secure, username: config.username,
    sender: config.sender, senderName: config.senderName, replyTo: config.replyTo,
    password: { configured, masked: configured ? '********' : '' }, source: row ? 'settings' as const : 'environment' as const };
}

export async function savePlatformSmtpConfig(input: Omit<SmtpSettings, 'password' | 'senderName'> & { password?: string; senderName?: string }, actorUserId: string, requestId: string, workspaceId: string) {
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
  if (!config.host || !(config.sender || config.username) || (Boolean(config.username) !== Boolean(config.password))) throw new Error('SMTP_NOT_CONFIGURED');
  return nodemailer.createTransport({ host: config.host, port: config.port, secure: config.secure,
    auth: config.username ? { user: config.username, pass: config.password } : undefined,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000 });
}

export async function verifySmtpConnection() {
  const transport = createTransport(await getPlatformSmtpConfig());
  try { await transport.verify(); } finally { transport.close(); }
}

export async function sendSmtpTestEmail(to: string) {
  const config = await getPlatformSmtpConfig();
  const transport = createTransport(config);
  try {
    await transport.sendMail({ from: config.senderName ? { name: config.senderName, address: config.sender || config.username } : config.sender || config.username,
      to, replyTo: config.replyTo || undefined, subject: '龙道智能带货平台 SMTP 测试邮件', text: 'SMTP 邮件配置测试成功。' });
  } finally { transport.close(); }
}
