import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { AlipaySdk } from 'alipay-sdk';
import { HttpError } from '../../infrastructure/http.js';
import { alipayVaultState, storedAlipayMaterial, alipayConfigStatus, type AlipayMaterial } from './alipay-vault.js';

export type AlipayConfig = {
  version: string; environment: 'sandbox' | 'production'; appId: string; sellerId: string;
  privateKeyPath?: string; alipayPublicKeyPath?: string; appCertPath?: string;
  alipayPublicCertPath?: string; alipayRootCertPath?: string; keyType?: 'PKCS1' | 'PKCS8';
  notifyUrl: string; returnUrl: string;
  material?: AlipayMaterial;
};
export type AlipayResult = Record<string, string | undefined>;
export interface AlipayGateway {
  config: AlipayConfig;
  checkout(orderNo: string, amountFen: number, subject: string, expiresAt: Date): string;
  verify(parameters: Record<string, string>): boolean;
  execute(method: string, content: Record<string, unknown>): Promise<AlipayResult>;
}
export type GatewayResolver = (version?: string) => AlipayGateway | Promise<AlipayGateway>;

export function alipayTimestamp(value: string | undefined): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(value.replace(' ', 'T') + '+08:00');
  return Number.isFinite(date.getTime()) ? date : null;
}

export function fenToYuan(fen: number) {
  if (!Number.isSafeInteger(fen) || fen <= 0 || fen > 100000000) throw new HttpError(400, 'PAYMENT_AMOUNT_INVALID');
  return `${Math.floor(fen / 100)}.${String(fen % 100).padStart(2, '0')}`;
}
export function yuanToFen(value: string | undefined) {
  if (!value || !/^\d{1,7}(\.\d{1,2})?$/.test(value)) throw new HttpError(400, 'PAYMENT_AMOUNT_INVALID');
  const [whole, fraction = ''] = value.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 100000000) throw new HttpError(400, 'PAYMENT_AMOUNT_INVALID');
  return amount;
}

export function loadAlipayConfigs() {
  if (!process.env.ALIPAY_CONFIG_FILE) throw new HttpError(503, 'ALIPAY_NOT_CONFIGURED', '支付宝尚未配置，请联系平台');
  try {
    const file = resolve(process.env.ALIPAY_CONFIG_FILE);
    const value = JSON.parse(readFileSync(file, 'utf8')) as { activeVersion: string; configs: AlipayConfig[] };
    const environment = process.env.ALIPAY_ENVIRONMENT ?? 'production';
    if (!['sandbox', 'production'].includes(environment)) throw new Error();
    // Sandbox credits must never be usable against a production customer's balance.
    if (environment === 'sandbox' && (process.env.NODE_ENV === 'production'
      || !/(?:sandbox|billing_test_)/i.test(new URL(process.env.DATABASE_URL ?? '').pathname))) throw new Error();
    if (!Array.isArray(value.configs) || !value.configs.length || new Set(value.configs.map(c => c.version)).size !== value.configs.length) throw new Error();
    for (const c of value.configs) {
      if (!/^[\w.-]{1,80}$/.test(c.version) || c.environment !== environment
        || !/^\d{10,32}$/.test(c.appId) || !/^\d{10,32}$/.test(c.sellerId) || !c.privateKeyPath
        || !(c.alipayPublicKeyPath || c.appCertPath && c.alipayPublicCertPath && c.alipayRootCertPath)
        || c.keyType && !['PKCS1', 'PKCS8'].includes(c.keyType)) throw new Error();
      for (const key of ['notifyUrl', 'returnUrl'] as const) {
        const url = new URL(c[key]);
        if (url.username || url.password || url.protocol !== 'https:' || url.hash) throw new Error();
        if (key === 'notifyUrl' && (url.pathname !== '/api/payments/alipay/notify' || url.search)) throw new Error();
      }
      for (const key of ['privateKeyPath', 'alipayPublicKeyPath', 'appCertPath', 'alipayPublicCertPath', 'alipayRootCertPath'] as const) {
        if (c[key]) c[key] = resolve(dirname(file), c[key]!);
      }
    }
    if (!value.configs.some(c => c.version === value.activeVersion)) throw new Error();
    return value;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, 'ALIPAY_CONFIG_INVALID', '支付宝配置无效，请联系平台');
  }
}

export const resolveAlipayGateway: GatewayResolver = async (version) => {
  const state = await alipayVaultState();
  if (!version && !(state ? state.enabled : process.env.ALIPAY_ENABLED === 'true')) throw new HttpError(503, 'ALIPAY_DISABLED', '支付宝在线支付暂未开放');
  const selected = version ?? state?.activeVersion;
  if (selected?.startsWith('secure-')) {
    const material = await storedAlipayMaterial(selected);
    if (!material) throw new HttpError(503, 'ALIPAY_CONFIG_VERSION_UNAVAILABLE');
    if (material.environment !== (process.env.ALIPAY_ENVIRONMENT || 'production')
      || material.environment === 'sandbox' && (process.env.NODE_ENV === 'production'
        || !/(?:sandbox|billing_test_)/i.test(new URL(process.env.DATABASE_URL || '').pathname))) {
      throw new HttpError(503, 'ALIPAY_CONFIG_ENVIRONMENT', '支付环境与商户配置不一致，请联系服务器管理员');
    }
    return createAlipayGateway({ ...material, version: selected, material });
  }
  const configuration = loadAlipayConfigs();
  const config = configuration.configs.find(c => c.version === (selected ?? configuration.activeVersion));
  if (!config) throw new HttpError(503, 'ALIPAY_CONFIG_VERSION_UNAVAILABLE', '原支付配置不可用，请联系平台');
  return createAlipayGateway(config);
};

export function createAlipayGateway(config: AlipayConfig): AlipayGateway {
  let sdk: AlipaySdk;
  try {
    sdk = new AlipaySdk({ appId: config.appId, privateKey: config.material?.privateKey ?? readFileSync(config.privateKeyPath!, 'utf8'),
      alipayPublicKey: config.material?.alipayPublicKey ?? (config.alipayPublicKeyPath ? readFileSync(config.alipayPublicKeyPath, 'utf8') : undefined),
      appCertContent: config.material?.appCert, alipayPublicCertContent: config.material?.alipayPublicCert,
      alipayRootCertContent: config.material?.alipayRootCert,
      appCertPath: config.appCertPath, alipayPublicCertPath: config.alipayPublicCertPath,
      alipayRootCertPath: config.alipayRootCertPath, keyType: config.keyType ?? 'PKCS8', signType: 'RSA2',
      gateway: config.environment === 'production' ? 'https://openapi.alipay.com/gateway.do' : 'https://openapi-sandbox.dl.alipaydev.com/gateway.do',
      timeout: 15000, camelcase: false });
  } catch { throw new HttpError(503, 'ALIPAY_KEYS_INVALID', '支付宝密钥或证书不可用，请联系平台'); }
  return {
    config,
    checkout(orderNo, amountFen, subject, expiresAt) {
      const returnUrl = new URL(config.returnUrl); returnUrl.searchParams.set('payment_return', '1');
      return sdk.pageExecute('alipay.trade.page.pay', 'GET', {
        notifyUrl: config.notifyUrl, returnUrl: returnUrl.toString(), bizContent: {
          out_trade_no: orderNo, total_amount: fenToYuan(amountFen), subject: subject.slice(0, 120),
          product_code: 'FAST_INSTANT_TRADE_PAY',
          time_expire: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
            day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(expiresAt),
        },
      });
    },
    verify(parameters) { try { return sdk.checkNotifySignV2(parameters); } catch { return false; } },
    async execute(method, bizContent) {
      try { return await sdk.exec(method, { bizContent }, { validateSign: true }); }
      catch { throw new HttpError(502, 'ALIPAY_REQUEST_UNCERTAIN', '支付接口暂未确认结果，请刷新订单，勿重复付款'); }
    },
  };
}

export async function alipayAvailability() {
  try { const { config } = await resolveAlipayGateway(); return { enabled: true, environment: config.environment }; }
  catch { return { enabled: false, environment: null }; }
}

export async function alipayVersions() {
  const status = await alipayConfigStatus();
  const versions = status.versions.map(c => ({ version: c.version, environment: process.env.ALIPAY_ENVIRONMENT || 'production' }));
  if (process.env.ALIPAY_CONFIG_FILE) {
    try { versions.push(...loadAlipayConfigs().configs.map(c => ({ version: c.version, environment: c.environment }))); } catch { /* Legacy configuration unavailable. */ }
  }
  return versions;
}
