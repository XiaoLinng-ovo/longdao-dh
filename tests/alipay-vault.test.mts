import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAlipayGateway } from '../apps/server/src/modules/billing/alipay.js';
import { encryptAlipayMaterial, decryptAlipayMaterial, validateAlipayMaterial, type AlipayMaterial } from '../apps/server/src/modules/billing/alipay-vault.js';

test('payment vault encrypts every entered field and authenticates version, ciphertext and key', () => {
  const previous = process.env.ALIPAY_ENCRYPTION_KEY;
  process.env.ALIPAY_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  const input = { appId: '2026111700123456', privateKey: 'DO-NOT-STORE-PLAINTEXT', notifyUrl: 'https://merchant.invalid/api/payments/alipay/notify' } as AlipayMaterial;
  try {
    const encrypted = encryptAlipayMaterial('secure-one', input);
    const second = encryptAlipayMaterial('secure-one', input);
    assert.notEqual(encrypted.iv, second.iv); assert.notEqual(encrypted.ciphertext, second.ciphertext);
    assert.deepEqual(decryptAlipayMaterial('secure-one', encrypted), input);
    for (const value of Object.values(input)) assert.ok(!JSON.stringify(encrypted).includes(value));
    assert.throws(() => decryptAlipayMaterial('secure-two', encrypted), /无法安全解密/);
    assert.throws(() => decryptAlipayMaterial('secure-one', { ...encrypted, ciphertext: Buffer.from('tampered').toString('base64') }), /无法安全解密/);
    assert.throws(() => decryptAlipayMaterial('secure-one', { ...encrypted, authTag: randomBytes(16).toString('base64') }), /无法安全解密/);
    process.env.ALIPAY_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    assert.throws(() => decryptAlipayMaterial('secure-one', encrypted), /无法安全解密/);
    process.env.ALIPAY_ENCRYPTION_KEY = 'short-or-default-key';
    assert.throws(() => encryptAlipayMaterial('secure-one', input), /安全存储未就绪/);
  } finally { if (previous === undefined) delete process.env.ALIPAY_ENCRYPTION_KEY; else process.env.ALIPAY_ENCRYPTION_KEY = previous; }
});

test('payment configuration validates RSA2 keys, callback URL, certificate mode and environment', () => {
  const previous = process.env.ALIPAY_ENVIRONMENT;
  process.env.ALIPAY_ENVIRONMENT = 'production';
  const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const provider = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const input: AlipayMaterial = { environment: 'production', mode: 'public-key', appId: '2026111700000001', sellerId: '2088000000000001',
    privateKey: merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), keyType: 'PKCS8',
    alipayPublicKey: provider.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    notifyUrl: 'https://merchant.invalid/api/payments/alipay/notify', returnUrl: 'https://merchant.invalid/billing' };
  try {
    assert.equal(validateAlipayMaterial(input).appId, input.appId);
    for (const bad of [{ notifyUrl: 'http://merchant.invalid/api/payments/alipay/notify' }, { notifyUrl: 'https://merchant.invalid/wrong' },
      { notifyUrl: `${input.notifyUrl}?secret=bad` }, { returnUrl: 'https://user:password@merchant.invalid/billing' },
      { environment: 'sandbox' }, { privateKey: 'D:\\keys\\private.pem' }, { mode: 'certificate' },
      { keyType: 'PKCS1' }, { alipayPublicKey: merchant.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
      { privateKey: generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() },
    ]) assert.throws(() => validateAlipayMaterial({ ...input, ...bad } as AlipayMaterial), /配置校验失败/);
  } finally { if (previous === undefined) delete process.env.ALIPAY_ENVIRONMENT; else process.env.ALIPAY_ENVIRONMENT = previous; }
});

test('certificate PEM inputs initialize SDK and reject mismatched merchant keys or unrelated roots', async t => {
  const openssl = process.env.OPENSSL_BIN || 'openssl';
  if (spawnSync(openssl, ['version'], { windowsHide: true }).status !== 0) { t.skip('OpenSSL is needed for temporary certificate fixtures'); return; }
  const directory = await mkdtemp(join(tmpdir(), 'alipay-vault-cert-'));
  const previous = process.env.ALIPAY_ENVIRONMENT; process.env.ALIPAY_ENVIRONMENT = 'production';
  const run = (...args: string[]) => execFileSync(openssl, args, { cwd: directory, windowsHide: true, stdio: 'pipe' });
  const read = (name: string) => readFile(join(directory, name), 'utf8');
  try {
    for (const name of ['root', 'merchant']) run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '2',
      '-subj', `/C=CN/O=QA Only/CN=${name}`, '-keyout', `${name}.key`, '-out', `${name}.crt`);
    run('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/C=CN/O=QA Only/CN=provider', '-keyout', 'provider.key', '-out', 'provider.csr');
    run('x509', '-req', '-in', 'provider.csr', '-CA', 'root.crt', '-CAkey', 'root.key', '-CAcreateserial', '-out', 'provider.crt', '-days', '2', '-sha256');
    const material: AlipayMaterial = { environment: 'production', mode: 'certificate', appId: '2026111700000001', sellerId: '2088000000000001',
      privateKey: await read('merchant.key'), keyType: 'PKCS8', appCert: await read('merchant.crt'),
      alipayPublicCert: await read('provider.crt'), alipayRootCert: await read('root.crt'),
      notifyUrl: 'https://merchant.invalid/api/payments/alipay/notify', returnUrl: 'https://merchant.invalid/billing' };
    const checked = validateAlipayMaterial(material);
    const unrelatedKey = await read('provider.key');
    const gateway = createAlipayGateway({ ...checked, material: checked, version: 'certificate-test' });
    const checkout = new URL(gateway.checkout('LD-cert-qa', 1, 'QA only', new Date(Date.now() + 60000)));
    assert.ok(checkout.searchParams.get('app_cert_sn')); assert.ok(checkout.searchParams.get('alipay_root_cert_sn'));
    assert.throws(() => validateAlipayMaterial({ ...material, privateKey: checked.privateKey.replace('PRIVATE KEY', 'RSA PRIVATE KEY') }), /配置校验失败/);
    assert.throws(() => validateAlipayMaterial({ ...material, privateKey: unrelatedKey }), /配置校验失败/);
    assert.throws(() => validateAlipayMaterial({ ...material, alipayRootCert: material.appCert }), /配置校验失败/);
  } finally {
    if (previous === undefined) delete process.env.ALIPAY_ENVIRONMENT; else process.env.ALIPAY_ENVIRONMENT = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
