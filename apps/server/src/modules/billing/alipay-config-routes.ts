import type { FastifyInstance } from 'fastify';
import { HttpError, platformUser } from '../../infrastructure/http.js';
import { hasSessionCookie, readCsrfCookie, CSRF_HEADER } from '../../infrastructure/session.js';
import { fail, ok } from '../../types.js';
import { requirePlatformBillingOperator } from './service.js';
import { createAlipayGateway, resolveAlipayGateway, alipayAvailability } from './alipay.js';
import { alipayConfigStatus, confirmAlipayAdminPassword, saveAlipayMaterial, storedAlipayMaterial,
  updateAlipayState, validateAlipayMaterial, type AlipayMaterial, type VaultState } from './alipay-vault.js';

const password = { type: 'string', minLength: 1, maxLength: 256 };
const pem = { type: 'string', minLength: 1, maxLength: 65536 };
const configSchema = { type: 'object', additionalProperties: false,
  required: ['environment', 'appId', 'sellerId', 'notifyUrl', 'returnUrl', 'keyType', 'mode', 'privateKey'], properties: {
    environment: { enum: ['production', 'sandbox'] }, appId: { type: 'string', pattern: '^\\d{10,32}$' },
    sellerId: { type: 'string', pattern: '^\\d{10,32}$' }, keyType: { enum: ['PKCS1', 'PKCS8'] },
    mode: { enum: ['public-key', 'certificate'] }, notifyUrl: { type: 'string', maxLength: 2048 },
    returnUrl: { type: 'string', maxLength: 2048 }, privateKey: pem, alipayPublicKey: pem,
    appCert: pem, alipayPublicCert: pem, alipayRootCert: pem,
  } };

export async function registerAlipayConfigRoutes(app: FastifyInstance) {
  void app.register(async secure => {
    secure.addHook('onRequest', async (request, reply) => {
      reply.header('cache-control', 'no-store, max-age=0').header('pragma', 'no-cache').header('x-content-type-options', 'nosniff');
      const user = await platformUser(request);
      await requirePlatformBillingOperator(user.id);
      // Only explicitly trusted loopback TLS terminators may forward the production scheme.
      const localProxy = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.ip)
        && process.env.ALIPAY_TRUST_LOOPBACK_PROXY === 'true' && request.headers['x-forwarded-proto'] === 'https';
      if (process.env.NODE_ENV === 'production' && request.protocol !== 'https' && !localProxy) {
        throw new HttpError(403, 'ALIPAY_HTTPS_REQUIRED', '支付配置只允许通过 HTTPS 访问');
      }
      // Unlike the general API guard, a matching Origin never replaces CSRF protection here.
      if (request.method !== 'GET' && hasSessionCookie(request)
        && (!readCsrfCookie(request) || request.headers[CSRF_HEADER] !== readCsrfCookie(request))) {
        throw new HttpError(403, 'CSRF_TOKEN_INVALID', '安全验证已失效，请刷新页面后重试');
      }
    });
    secure.setErrorHandler((error, request, reply) => {
      // Never serialize validator inputs, SDK errors, key contents or database error details.
      if (error instanceof HttpError) return fail(request, reply, error.statusCode, error.code, error.message);
      const known = error as { validation?: unknown; statusCode?: number };
      if (known.validation || known.statusCode === 400 || known.statusCode === 413) return fail(request, reply, known.statusCode === 413 ? 413 : 400, 'ALIPAY_CONFIG_INVALID', '配置格式无效或内容过大');
      request.log.error({ code: 'ALIPAY_CONFIG_STORAGE_ERROR', requestId: request.requestId }, 'Payment configuration operation failed');
      return fail(request, reply, 503, 'ALIPAY_CONFIG_STORAGE_ERROR', '支付配置操作未完成，请刷新确认后重试');
    });
    secure.get('/', async request => ok(request, { ...await alipayConfigStatus(),
      environment: process.env.ALIPAY_ENVIRONMENT || 'production', availability: await alipayAvailability() }));
    secure.post<{ Body: { config: AlipayMaterial; adminPassword: string } }>('/versions', { bodyLimit: 320000,
      schema: { body: { type: 'object', additionalProperties: false, required: ['config', 'adminPassword'], properties: { config: configSchema, adminPassword: password } } },
    }, async request => {
      const user = await platformUser(request);
      await confirmAlipayAdminPassword(user.id, request.body.adminPassword);
      const material = validateAlipayMaterial(request.body.config);
      // SDK initialization and signing are local validation, not a live payment or merchant-authentication claim.
      createAlipayGateway({ ...material, material, version: 'validation-only' });
      return ok(request, await saveAlipayMaterial(material, user, request.requestId));
    });
    secure.post<{ Body: VaultState & { adminPassword: string } }>('/activation', { bodyLimit: 4096,
      schema: { body: { type: 'object', additionalProperties: false, required: ['activeVersion', 'enabled', 'revision', 'adminPassword'], properties: {
        activeVersion: { anyOf: [{ type: 'string', pattern: '^secure-[a-f0-9-]{36}$' }, { type: 'null' }] },
        enabled: { type: 'boolean' }, revision: { type: 'integer', minimum: 0, maximum: 2147483646 }, adminPassword: password,
      } } },
    }, async request => {
      const user = await platformUser(request);
      await confirmAlipayAdminPassword(user.id, request.body.adminPassword);
      if (request.body.enabled) {
        if (!request.body.activeVersion) throw new HttpError(400, 'ALIPAY_CONFIG_REQUIRED', '请先选择配置版本');
        const material = await storedAlipayMaterial(request.body.activeVersion);
        if (!material) throw new HttpError(404, 'ALIPAY_CONFIG_NOT_FOUND');
        validateAlipayMaterial(material);
        await resolveAlipayGateway(request.body.activeVersion);
      }
      return ok(request, await updateAlipayState(request.body, user, request.requestId));
    });
  }, { prefix: '/api/v1/platform-billing/alipay-config' });
}
