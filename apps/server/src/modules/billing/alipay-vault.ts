import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, randomBytes, randomUUID, sign, verify, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { audit, HttpError } from '../../infrastructure/http.js';
import { verifyPassword } from '../../infrastructure/password.js';

export type AlipayMaterial = {
  environment: 'production' | 'sandbox'; appId: string; sellerId: string;
  notifyUrl: string; returnUrl: string; keyType: 'PKCS1' | 'PKCS8';
  mode: 'public-key' | 'certificate'; privateKey: string; alipayPublicKey?: string;
  appCert?: string; alipayPublicCert?: string; alipayRootCert?: string;
};
type Envelope = { ciphertext: string; iv: string; authTag: string };
export type VaultState = { activeVersion: string | null; enabled: boolean; revision: number };
type Actor = { id: string; workspaceId: string | null };

export function alipayVaultKeyPath() {
  return process.env.ALIPAY_ENCRYPTION_KEY_FILE || join(process.env.LOCALAPPDATA || homedir(), 'Longdao', 'secrets', 'alipay.key');
}
function masterKey() {
  try {
    const value = (process.env.ALIPAY_ENCRYPTION_KEY || readFileSync(alipayVaultKeyPath(), 'utf8')).trim();
    if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) throw new Error();
    const key = Buffer.from(value, 'base64');
    if (key.length !== 32) throw new Error();
    return key;
  } catch { throw new HttpError(503, 'ALIPAY_VAULT_LOCKED', '支付配置安全存储未就绪，请由服务器管理员配置加密主密钥'); }
}
export function alipayVaultReady() { try { masterKey(); return true; } catch { return false; } }
export function encryptAlipayMaterial(version: string, material: AlipayMaterial): Envelope {
  const iv = randomBytes(12);
  const authenticated = createCipheriv('aes-256-gcm', masterKey(), iv);
  // Bind ciphertext to its immutable version to reject row substitution.
  authenticated.setAAD(Buffer.from(`longdao:alipay:v1:${version}`));
  return { ciphertext: Buffer.concat([authenticated.update(JSON.stringify(material), 'utf8'), authenticated.final()]).toString('base64'),
    iv: iv.toString('base64'), authTag: authenticated.getAuthTag().toString('base64') };
}
export function decryptAlipayMaterial(version: string, value: Envelope): AlipayMaterial {
  const key = masterKey();
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(value.iv, 'base64'));
    decipher.setAAD(Buffer.from(`longdao:alipay:v1:${version}`));
    decipher.setAuthTag(Buffer.from(value.authTag, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.ciphertext, 'base64')), decipher.final()]).toString('utf8'));
  } catch { throw new HttpError(503, 'ALIPAY_VAULT_UNREADABLE', '支付配置无法安全解密，请检查主密钥或备份，切勿覆盖历史配置'); }
}
export function validateAlipayMaterial(input: AlipayMaterial): AlipayMaterial {
  try {
    if (!['production', 'sandbox'].includes(input.environment) || !['PKCS1', 'PKCS8'].includes(input.keyType)
      || !['public-key', 'certificate'].includes(input.mode) || !/^\d{10,32}$/.test(input.appId) || !/^\d{10,32}$/.test(input.sellerId)) throw new Error();
    if (input.environment !== (process.env.ALIPAY_ENVIRONMENT || 'production')) throw new Error();
    if (input.environment === 'sandbox' && (process.env.NODE_ENV === 'production'
      || !/(?:sandbox|billing_test_)/i.test(new URL(process.env.DATABASE_URL || '').pathname))) throw new Error();
    for (const field of ['notifyUrl', 'returnUrl'] as const) {
      const url = new URL(input[field]);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port && url.port !== '443') throw new Error();
      if (field === 'notifyUrl' && (url.pathname !== '/api/payments/alipay/notify' || url.search)) throw new Error();
    }
    // Private keys must be explicit PEM, not a server filesystem path or an ambiguous key type.
    if (!input.privateKey.startsWith(input.keyType === 'PKCS8' ? '-----BEGIN PRIVATE KEY-----' : '-----BEGIN RSA PRIVATE KEY-----')) throw new Error();
    const privateKey = createPrivateKey(input.privateKey);
    const rsa = (key: ReturnType<typeof createPublicKey>) => key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength || 0) >= 2048;
    if (!rsa(createPublicKey(privateKey))) throw new Error();
    const probe = Buffer.from('longdao-alipay-local-validation');
    if (!verify('RSA-SHA256', probe, createPublicKey(privateKey), sign('RSA-SHA256', probe, privateKey))) throw new Error();
    const material: AlipayMaterial = { environment: input.environment, appId: input.appId, sellerId: input.sellerId,
      notifyUrl: input.notifyUrl, returnUrl: input.returnUrl, mode: input.mode, keyType: input.keyType, privateKey: input.privateKey };
    if (input.mode === 'public-key') {
      const publicKey = createPublicKey(input.alipayPublicKey || '');
      if (!rsa(publicKey) || publicKey.equals(createPublicKey(privateKey))) throw new Error();
      material.alipayPublicKey = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    } else {
      const app = new X509Certificate(input.appCert || '');
      const alipay = new X509Certificate(input.alipayPublicCert || '');
      if (!rsa(app.publicKey) || !rsa(alipay.publicKey) || !app.publicKey.equals(createPublicKey(privateKey)) || alipay.publicKey.equals(app.publicKey)) throw new Error();
      for (const cert of [app, alipay]) if (Date.parse(cert.validFrom) > Date.now() || Date.parse(cert.validTo) <= Date.now()) throw new Error();
      const roots = (input.alipayRootCert || '').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
      if (!roots?.length || roots.length > 10) throw new Error();
      const certificates = roots.map(root => new X509Certificate(root));
      if (!certificates.some(root => alipay.verify(root.publicKey) && Date.parse(root.validTo) > Date.now())) throw new Error();
      material.appCert = input.appCert; material.alipayPublicCert = input.alipayPublicCert; material.alipayRootCert = input.alipayRootCert;
    }
    return material;
  } catch { throw new HttpError(400, 'ALIPAY_CONFIG_INVALID', '配置校验失败：请检查商户编号、HTTPS 回调、RSA2 密钥或证书以及支付环境'); }
}
export async function alipayVaultState(): Promise<VaultState | null> {
  return (await query<VaultState>('SELECT active_version AS "activeVersion",enabled,revision FROM billing_alipay_settings WHERE singleton=true'))?.rows[0] || null;
}
export async function storedAlipayMaterial(version: string) {
  const row = (await query<Envelope>('SELECT ciphertext,iv,auth_tag AS "authTag" FROM billing_alipay_configs WHERE version=$1', [version]))?.rows[0];
  return row ? decryptAlipayMaterial(version, row) : null;
}
export async function alipayConfigStatus() {
  const state = await alipayVaultState();
  const rows = (await query<{ id: string; version: string; createdAt: string }>(
    'SELECT id,version,created_at AS "createdAt" FROM billing_alipay_configs ORDER BY created_at DESC,id DESC LIMIT 100'))?.rows || [];
  return { ...(state || { activeVersion: null, enabled: false, revision: 0 }), managed: Boolean(state),
    vaultReady: alipayVaultReady(), versions: rows };
}
export async function confirmAlipayAdminPassword(userId: string, password: string) {
  const result = await withTransaction(async client => {
    await client.query('INSERT INTO billing_alipay_auth_guards(user_id) VALUES($1) ON CONFLICT DO NOTHING', [userId]);
    const guard = (await client.query('SELECT failures,window_started_at FROM billing_alipay_auth_guards WHERE user_id=$1 FOR UPDATE', [userId])).rows[0];
    const recent = Date.now() - new Date(guard.window_started_at).getTime() < 15 * 60000;
    if (recent && guard.failures >= 5) return 'limited';
    const user = (await client.query('SELECT password_hash FROM users WHERE id=$1', [userId])).rows[0];
    let valid = false;
    try { valid = Boolean(user && await verifyPassword(password, user.password_hash)); } catch { /* Fail closed for invalid legacy password hashes. */ }
    await client.query(`UPDATE billing_alipay_auth_guards SET failures=$2,window_started_at=CASE WHEN $3 THEN window_started_at ELSE now() END WHERE user_id=$1`,
      [userId, valid ? 0 : (recent ? guard.failures : 0) + 1, recent]);
    return valid ? 'ok' : 'invalid';
  });
  if (result === 'limited') throw new HttpError(429, 'ALIPAY_REAUTH_LIMITED', '密码验证失败次数过多，请在 15 分钟后重试');
  if (result !== 'ok') throw new HttpError(403, 'ALIPAY_REAUTH_FAILED', '管理员密码验证失败');
}
export async function saveAlipayMaterial(material: AlipayMaterial, actor: Actor, requestId: string) {
  const id = randomUUID(), version = `secure-${id}`, envelope = encryptAlipayMaterial(version, material);
  await withTransaction(async client => {
    await client.query(`INSERT INTO billing_alipay_configs(id,version,ciphertext,iv,auth_tag,created_by) VALUES($1,$2,$3,$4,$5,$6)`,
      [id, version, envelope.ciphertext, envelope.iv, envelope.authTag, actor.id]);
    await audit(client, actor.workspaceId, actor.id, 'billing.alipay.config.create', 'alipay_config', id, requestId);
  });
  return { version };
}
export async function updateAlipayState(input: VaultState, actor: Actor, requestId: string) {
  return withTransaction(async client => {
    await client.query('INSERT INTO billing_alipay_settings(singleton) VALUES(true) ON CONFLICT DO NOTHING');
    const current = (await client.query('SELECT revision FROM billing_alipay_settings WHERE singleton=true FOR UPDATE')).rows[0];
    if (current.revision !== input.revision) throw new HttpError(409, 'ALIPAY_CONFIG_CONFLICT', '配置已被其他管理员修改，请刷新后重试');
    if (input.activeVersion && !(await client.query('SELECT 1 FROM billing_alipay_configs WHERE version=$1', [input.activeVersion])).rowCount) throw new HttpError(404, 'ALIPAY_CONFIG_NOT_FOUND');
    if (input.enabled && !input.activeVersion) throw new HttpError(400, 'ALIPAY_CONFIG_REQUIRED', '请先选择已保存的配置版本');
    await client.query('UPDATE billing_alipay_settings SET active_version=$1,enabled=$2,revision=revision+1,updated_at=now() WHERE singleton=true', [input.activeVersion, input.enabled]);
    await audit(client, actor.workspaceId, actor.id, input.enabled ? 'billing.alipay.enable' : 'billing.alipay.disable', 'alipay_config',
      input.activeVersion?.replace(/^secure-/, '') || null, requestId);
    return { updated: true };
  });
}
