import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  buyinSelectedAllianceAdapter,
  type BuyinCapabilities,
  type BuyinCredentials,
  type BuyinExchangeResult,
  type BuyinSelectedAllianceAdapter,
} from '../infrastructure/buyin-selected-alliance/adapter.js';
import { HttpError, audit, tenantAdmin } from '../infrastructure/http.js';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { ok } from '../types.js';
import { decryptSecret, encryptSecret } from './settings/secrets.js';

const PLATFORM_CODE = 'buyin_selected_alliance';
const CONNECTION_NAME = '百应精选联盟';
const REDIRECT_PATH = '/product-selection';
const TRANSACTION_TTL_MS = 10 * 60_000;

type AuthorizationStatus = 'pending' | 'connected' | 'permission_missing' | 'expired' | 'refresh_failed' | 'revoked';
type AuthorizationRow = {
  id: string;
  workspaceId: string;
  platformConnectionId: string | null;
  subjectType: string | null;
  subjectId: string | null;
  displayName: string | null;
  status: AuthorizationStatus;
  capabilities: unknown;
  credentialCiphertext: string | null;
  credentialIv: string | null;
  credentialAuthTag: string | null;
  accessTokenExpiresAt: string | null;
  refreshTokenExpiresAt: string | null;
  lastVerifiedAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  connectedAt: string | null;
};

const authorizationFields = `id, workspace_id AS "workspaceId", platform_connection_id AS "platformConnectionId",
  subject_type AS "subjectType", subject_id AS "subjectId", display_name AS "displayName", status, capabilities,
  credential_ciphertext AS "credentialCiphertext", credential_iv AS "credentialIv", credential_auth_tag AS "credentialAuthTag",
  access_token_expires_at AS "accessTokenExpiresAt", refresh_token_expires_at AS "refreshTokenExpiresAt",
  last_verified_at AS "lastVerifiedAt", last_error_code AS "lastErrorCode", last_error_message AS "lastErrorMessage",
  connected_at AS "connectedAt"`;

function sanitizedError(error: unknown): { code: string; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const codes = new Set(['BUYIN_OFFICIAL_AUTH_DISABLED', 'BUYIN_CONNECTOR_NOT_CONFIGURED', 'BUYIN_CONNECTOR_UNAVAILABLE',
    'BUYIN_AUTHORIZATION_STATE_INVALID', 'BUYIN_AUTHORIZATION_CODE_REQUIRED', 'BUYIN_PRODUCT_PERMISSION_MISSING',
    'BUYIN_AUTHORIZATION_EXPIRED', 'BUYIN_REFRESH_SUBJECT_CHANGED']);
  const code = codes.has(raw) ? raw : 'BUYIN_AUTHORIZATION_FAILED';
  const messages: Record<string, string> = {
    BUYIN_OFFICIAL_AUTH_DISABLED: '百应官方授权尚未启用',
    BUYIN_CONNECTOR_NOT_CONFIGURED: '百应官方连接器尚未配置',
    BUYIN_CONNECTOR_UNAVAILABLE: '百应官方连接服务暂时不可用',
    BUYIN_AUTHORIZATION_STATE_INVALID: '授权请求已失效，请重新连接',
    BUYIN_AUTHORIZATION_CODE_REQUIRED: '百应未返回有效授权码',
  };
  return { code, message: messages[code] ?? '百应授权未完成，请重新连接' };
}

export function hashBuyinAuthorizationState(state: string): string {
  return createHash('sha256').update(state).digest('hex');
}

function callbackUrl(): string {
  const configured = process.env.BUYIN_OAUTH_CALLBACK_URL?.trim() ?? '';
  if (!configured) throw new Error('BUYIN_CONNECTOR_NOT_CONFIGURED');
  const parsed = new URL(configured);
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password
    || parsed.pathname !== '/api/v1/buyin-connection/callback' || parsed.search || parsed.hash
    || (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:')) throw new Error('BUYIN_CALLBACK_URL_INVALID');
  return parsed.toString();
}

function webOrigin(): string {
  const configured = process.env.BUYIN_WEB_ORIGIN?.trim()
    || process.env.ENTERPRISE_INVITE_WEB_ORIGIN?.trim()
    || process.env.WEB_ORIGIN?.split(',')[0]?.trim()
    || 'http://127.0.0.1:5173';
  const parsed = new URL(configured);
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password
    || parsed.pathname !== '/' || parsed.search || parsed.hash
    || (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:')) throw new Error('BUYIN_WEB_ORIGIN_INVALID');
  return parsed.origin;
}

function resultRedirect(result: 'connected' | 'permission_missing' | 'error'): string {
  const target = new URL(REDIRECT_PATH, webOrigin());
  target.searchParams.set('buyin', result);
  return target.toString();
}

function normalizedCapabilities(value: unknown): BuyinCapabilities {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return {
    productSearch: input.productSearch === true,
    productDetail: input.productDetail === true,
    sku: input.sku === true,
    popularVideos: false,
  };
}

function maskSubjectId(value: string | null): string | null {
  if (!value) return null;
  if (value.length <= 8) return '****';
  return `${value.slice(0, 4)}****${value.slice(-4)}`;
}

function view(row?: AuthorizationRow) {
  if (!row || row.status === 'revoked') return { status: 'disconnected' as const };
  const expired = row.status === 'connected' && row.accessTokenExpiresAt && Date.parse(row.accessTokenExpiresAt) <= Date.now();
  return {
    status: expired ? 'expired' as const : row.status,
    displayName: row.displayName,
    subjectType: row.subjectType,
    maskedSubjectId: maskSubjectId(row.subjectId),
    capabilities: normalizedCapabilities(row.capabilities),
    connectedAt: row.connectedAt,
    expiresAt: row.accessTokenExpiresAt,
    lastVerifiedAt: row.lastVerifiedAt,
    errorCode: row.lastErrorCode,
    errorMessage: row.lastErrorMessage,
  };
}

async function authorizationForWorkspace(workspaceId: string): Promise<AuthorizationRow | undefined> {
  return (await query<AuthorizationRow>(`SELECT ${authorizationFields} FROM buyin_authorizations WHERE workspace_id=$1`, [workspaceId]))?.rows[0];
}

export async function resolveConnectedBuyinAuthorization(workspaceId: string) {
  const row = await authorizationForWorkspace(workspaceId);
  const capabilities = normalizedCapabilities(row?.capabilities);
  if (!row || row.status !== 'connected' || !capabilities.productSearch) throw new Error('BUYIN_AUTHORIZATION_REQUIRED');
  if (row.accessTokenExpiresAt && Date.parse(row.accessTokenExpiresAt) <= Date.now()) throw new Error('BUYIN_AUTHORIZATION_EXPIRED');
  if (!row.platformConnectionId || !row.subjectId) throw new Error('BUYIN_AUTHORIZATION_INVALID');
  return {
    authorizationId: row.id,
    connectionId: row.platformConnectionId,
    subjectId: row.subjectId,
    subjectType: row.subjectType,
    credentials: credentialsFrom(row),
  };
}

function credentialsFrom(row: AuthorizationRow): BuyinCredentials {
  if (!row.credentialCiphertext || !row.credentialIv || !row.credentialAuthTag) throw new Error('BUYIN_CREDENTIALS_MISSING');
  const value = JSON.parse(decryptSecret({ ciphertext: row.credentialCiphertext, iv: row.credentialIv, authTag: row.credentialAuthTag }));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('BUYIN_CREDENTIALS_INVALID');
  return value as BuyinCredentials;
}

async function ensureConnection(client: PoolClient, workspaceId: string, authState: 'authorized' | 'refresh_failed' | 'revoked') {
  const source = await client.query<{ id: string }>('SELECT id FROM source_platforms WHERE code=$1 AND status=\'active\'', [PLATFORM_CODE]);
  if (!source.rows[0]) throw new Error('BUYIN_SOURCE_PLATFORM_MISSING');
  return (await client.query<{ id: string }>(`INSERT INTO platform_connections(
      workspace_id,source_platform_id,platform_code,display_name,status,auth_state,metadata)
    VALUES($1,$2,$3,$4,$5,$6,'{"connectionKind":"selected_alliance"}'::jsonb)
    ON CONFLICT(workspace_id,platform_code,display_name) DO UPDATE SET
      source_platform_id=EXCLUDED.source_platform_id,status=EXCLUDED.status,auth_state=EXCLUDED.auth_state,
      last_error=NULL,updated_at=now()
    RETURNING id`, [workspaceId, source.rows[0].id, PLATFORM_CODE, CONNECTION_NAME, authState === 'revoked' ? 'revoked' : 'active', authState])).rows[0].id;
}

async function saveAuthorization(input: {
  transactionId: string;
  workspaceId: string;
  actorId: string;
  requestId: string;
  exchange: BuyinExchangeResult;
  capabilities: BuyinCapabilities;
}) {
  const encrypted = encryptSecret(JSON.stringify(input.exchange.credentials));
  const status: AuthorizationStatus = input.capabilities.productSearch ? 'connected' : 'permission_missing';
  return withTransaction(async (client) => {
    await lockWorkspace(client, input.workspaceId);
    await requireCurrentTransaction(client, input.transactionId, input.workspaceId, input.actorId);
    if (!input.exchange.accessTokenExpiresAt || Date.parse(input.exchange.accessTokenExpiresAt) <= Date.now()) {
      throw new Error('BUYIN_AUTHORIZATION_EXPIRED');
    }
    const connectionId = await ensureConnection(client, input.workspaceId, 'authorized');
    const saved = await client.query<AuthorizationRow>(`INSERT INTO buyin_authorizations(
        workspace_id,platform_connection_id,subject_type,subject_id,display_name,status,capabilities,
        credential_ciphertext,credential_iv,credential_auth_tag,access_token_expires_at,refresh_token_expires_at,
        last_verified_at,connected_by,connected_at,last_error_code,last_error_message,revoked_by,revoked_at)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,now(),$13,now(),$14,$15,NULL,NULL)
      ON CONFLICT(workspace_id) DO UPDATE SET
        platform_connection_id=EXCLUDED.platform_connection_id,subject_type=EXCLUDED.subject_type,subject_id=EXCLUDED.subject_id,
        display_name=EXCLUDED.display_name,status=EXCLUDED.status,capabilities=EXCLUDED.capabilities,
        credential_ciphertext=EXCLUDED.credential_ciphertext,credential_iv=EXCLUDED.credential_iv,
        credential_auth_tag=EXCLUDED.credential_auth_tag,access_token_expires_at=EXCLUDED.access_token_expires_at,
        refresh_token_expires_at=EXCLUDED.refresh_token_expires_at,last_verified_at=now(),connected_by=EXCLUDED.connected_by,
        connected_at=now(),last_error_code=EXCLUDED.last_error_code,last_error_message=EXCLUDED.last_error_message,
        revoked_by=NULL,revoked_at=NULL,updated_at=now()
      RETURNING ${authorizationFields}`,
    [input.workspaceId, connectionId, input.exchange.subject.type, input.exchange.subject.id, input.exchange.subject.displayName,
      status, JSON.stringify(input.capabilities), encrypted.ciphertext, encrypted.iv, encrypted.authTag,
      input.exchange.accessTokenExpiresAt, input.exchange.refreshTokenExpiresAt, input.actorId,
      status === 'permission_missing' ? 'BUYIN_PRODUCT_PERMISSION_MISSING' : null,
      status === 'permission_missing' ? '当前百应授权未开放商品检索权限，请重新授权' : null]);
    await client.query('UPDATE platform_connections SET encrypted_credential_ref=$2,credential_expires_at=$3 WHERE id=$1',
      [connectionId, saved.rows[0].id, input.exchange.accessTokenExpiresAt]);
    await audit(client, input.workspaceId, input.actorId, 'buyin.authorization.connected', 'buyin_authorization', saved.rows[0].id, input.requestId);
    return saved.rows[0];
  });
}

async function recordCallbackFailure(transactionId: string, workspaceId: string, actorId: string, requestId: string, error: unknown) {
  const safe = sanitizedError(error);
  await withTransaction(async (client) => {
    await lockWorkspace(client, workspaceId);
    try { await requireCurrentTransaction(client, transactionId, workspaceId, actorId); } catch { return; }
    // A failed reauthorization must not damage an existing usable connection.
    const existing = await client.query('SELECT 1 FROM buyin_authorizations WHERE workspace_id=$1 AND status=\'connected\'', [workspaceId]);
    if (existing.rowCount) {
      await audit(client, workspaceId, actorId, 'buyin.authorization.callback_failed', 'buyin_authorization_transaction', transactionId, requestId);
      return;
    }
    const connectionId = await ensureConnection(client, workspaceId, 'refresh_failed');
    const saved = await client.query<{ id: string }>(`INSERT INTO buyin_authorizations(
        workspace_id,platform_connection_id,status,last_error_code,last_error_message,connected_by)
      VALUES($1,$2,'pending',$3,$4,$5)
      ON CONFLICT(workspace_id) DO UPDATE SET status=CASE WHEN buyin_authorizations.status='connected' THEN buyin_authorizations.status ELSE 'pending' END,
        last_error_code=EXCLUDED.last_error_code,last_error_message=EXCLUDED.last_error_message,updated_at=now()
      RETURNING id`, [workspaceId, connectionId, safe.code, safe.message, actorId]);
    await audit(client, workspaceId, actorId, 'buyin.authorization.callback_failed', 'buyin_authorization', saved.rows[0].id, requestId);
  });
}

async function beginAuthorization(input: { workspaceId: string; actorId: string; requestId: string; adapter: BuyinSelectedAllianceAdapter }) {
  const redirectUri = callbackUrl();
  webOrigin();
  const state = randomBytes(32).toString('base64url');
  const stateHash = hashBuyinAuthorizationState(state);
  await withTransaction(async client => {
    await lockWorkspace(client, input.workspaceId);
    await requireActiveAdministrator(client, input.workspaceId, input.actorId);
    await client.query('UPDATE buyin_authorization_transactions SET invalidated_at=now() WHERE workspace_id=$1 AND invalidated_at IS NULL', [input.workspaceId]);
    const recent = await client.query<{ count: number }>(`SELECT count(*)::int AS count FROM buyin_authorization_transactions
      WHERE workspace_id=$1 AND created_at>now()-interval '10 minutes'`, [input.workspaceId]);
    if (recent.rows[0].count >= 10) throw new HttpError(429, 'BUYIN_AUTHORIZATION_RATE_LIMIT', '授权操作过于频繁，请稍后重试');
    await client.query(`INSERT INTO buyin_authorization_transactions(workspace_id,requested_by,state_hash,redirect_path,expires_at)
      VALUES($1,$2,$3,$4,$5)`, [input.workspaceId, input.actorId, stateHash, REDIRECT_PATH, new Date(Date.now() + TRANSACTION_TTL_MS)]);
  });
  try {
    const authorizationUrl = await input.adapter.buildAuthorizationUrl({ state, redirectUri });
    await withTransaction(async client => audit(client, input.workspaceId, input.actorId, 'buyin.authorization.start', 'buyin_authorization_transaction', null, input.requestId));
    return { authorizationUrl, expiresInSeconds: TRANSACTION_TTL_MS / 1000 };
  } catch (error) {
    await query('DELETE FROM buyin_authorization_transactions WHERE state_hash=$1 AND consumed_at IS NULL', [stateHash]);
    const safe = sanitizedError(error);
    throw new HttpError(503, safe.code, safe.message);
  }
}

async function lockWorkspace(client: PoolClient, workspaceId: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`buyin-authorization:${workspaceId}`]);
}

async function requireActiveAdministrator(client: PoolClient, workspaceId: string, actorId: string) {
  const found = await client.query(`SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id
    JOIN workspaces w ON w.id=m.workspace_id JOIN organizations o ON o.id=w.organization_id
    LEFT JOIN user_access_policies p ON p.user_id=u.id
    WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.status='active' AND o.status='active'
      AND u.lifecycle_status='active' AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)
      AND (m.role='tenant_admin' OR (m.role='platform_admin' AND EXISTS(SELECT 1 FROM platform_administrators a WHERE a.user_id=u.id)))
    FOR SHARE OF m,u,w,o`, [workspaceId, actorId]);
  if (!found.rowCount) throw new Error('BUYIN_AUTHORIZATION_STATE_INVALID');
}

async function requireCurrentTransaction(client: PoolClient, id: string, workspaceId: string, actorId: string) {
  const found = await client.query(`SELECT 1 FROM buyin_authorization_transactions WHERE id=$1 AND workspace_id=$2
    AND requested_by=$3 AND invalidated_at IS NULL AND expires_at>now() FOR UPDATE`, [id, workspaceId, actorId]);
  if (!found.rowCount) throw new Error('BUYIN_AUTHORIZATION_STATE_INVALID');
  await requireActiveAdministrator(client, workspaceId, actorId);
}

async function consumeTransaction(state: string) {
  return withTransaction(async (client) => {
    const result = await client.query<{ id: string; workspaceId: string; requestedBy: string }>(`SELECT id,workspace_id AS "workspaceId",requested_by AS "requestedBy"
      FROM buyin_authorization_transactions WHERE state_hash=$1 AND invalidated_at IS NULL AND consumed_at IS NULL AND expires_at>now() FOR UPDATE`, [hashBuyinAuthorizationState(state)]);
    const transaction = result.rows[0];
    if (!transaction) throw new Error('BUYIN_AUTHORIZATION_STATE_INVALID');
    await requireActiveAdministrator(client, transaction.workspaceId, transaction.requestedBy);
    await client.query('UPDATE buyin_authorization_transactions SET consumed_at=now() WHERE id=$1', [transaction.id]);
    return transaction;
  });
}

async function disconnect(workspaceId: string, actorId: string, requestId: string, adapter: BuyinSelectedAllianceAdapter) {
  const row = await withTransaction(async (client) => {
    await lockWorkspace(client, workspaceId);
    await requireActiveAdministrator(client, workspaceId, actorId);
    await client.query('UPDATE buyin_authorization_transactions SET invalidated_at=now() WHERE workspace_id=$1 AND invalidated_at IS NULL', [workspaceId]);
    const row = (await client.query<AuthorizationRow>(`SELECT ${authorizationFields} FROM buyin_authorizations WHERE workspace_id=$1 FOR UPDATE`, [workspaceId])).rows[0];
    if (!row || row.status === 'revoked') return undefined;
    await client.query(`UPDATE buyin_authorizations SET status='revoked',credential_ciphertext=NULL,credential_iv=NULL,
      credential_auth_tag=NULL,access_token_expires_at=NULL,refresh_token_expires_at=NULL,revoked_by=$2,revoked_at=now(),
      last_error_code=NULL,last_error_message=NULL,updated_at=now() WHERE workspace_id=$1`, [workspaceId, actorId]);
    if (row.platformConnectionId) await client.query(`UPDATE platform_connections SET status='revoked',auth_state='revoked',
      encrypted_credential_ref=NULL,credential_expires_at=NULL,last_error=$2,updated_at=now() WHERE id=$1 AND workspace_id=$3`,
    [row.platformConnectionId, null, workspaceId]);
    await audit(client, workspaceId, actorId, 'buyin.authorization.revoke', 'buyin_authorization', row.id, requestId);
    return row;
  });
  let upstreamRevoked = true;
  if (row) {
    try { await adapter.revokeAuthorization(credentialsFrom(row)); } catch { upstreamRevoked = false; }
  }
  return { status: 'disconnected' as const, upstreamRevoked };
}

export async function refreshExpiringBuyinAuthorizations(
  limit = 20,
  adapter: BuyinSelectedAllianceAdapter = buyinSelectedAllianceAdapter,
) {
  const cutoff = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
  return withTransaction(async (client) => {
    const locked = await client.query<AuthorizationRow>(`SELECT ${authorizationFields} FROM buyin_authorizations
      WHERE status='connected' AND access_token_expires_at IS NOT NULL AND access_token_expires_at<=$1
      ORDER BY access_token_expires_at LIMIT $2 FOR UPDATE SKIP LOCKED`, [cutoff, Math.max(1, Math.min(limit, 100))]);
    const result = { scanned: locked.rows.length, refreshed: 0, failed: 0 };
    for (const row of locked.rows) {
      try {
        const refreshed = await adapter.refreshCredentials(credentialsFrom(row));
        if (refreshed.subject.id !== row.subjectId || refreshed.subject.type !== row.subjectType) throw new Error('BUYIN_REFRESH_SUBJECT_CHANGED');
        if (!refreshed.accessTokenExpiresAt || Date.parse(refreshed.accessTokenExpiresAt) <= Date.now()) throw new Error('BUYIN_AUTHORIZATION_EXPIRED');
        const capabilities = normalizedCapabilities(await adapter.verifyCapabilities(refreshed.credentials));
        if (!capabilities.productSearch) throw new Error('BUYIN_PRODUCT_PERMISSION_MISSING');
        const encrypted = encryptSecret(JSON.stringify(refreshed.credentials));
        await client.query(`UPDATE buyin_authorizations SET status='connected',capabilities=$2::jsonb,
          credential_ciphertext=$3,credential_iv=$4,credential_auth_tag=$5,access_token_expires_at=$6,
          refresh_token_expires_at=$7,last_refresh_at=now(),last_verified_at=now(),last_error_code=NULL,
          last_error_message=NULL,updated_at=now() WHERE id=$1`, [row.id, JSON.stringify(capabilities), encrypted.ciphertext,
          encrypted.iv, encrypted.authTag, refreshed.accessTokenExpiresAt, refreshed.refreshTokenExpiresAt]);
        if (row.platformConnectionId) await client.query(`UPDATE platform_connections SET status='active',auth_state='authorized',
          credential_expires_at=$2,last_error=NULL,updated_at=now() WHERE id=$1`, [row.platformConnectionId, refreshed.accessTokenExpiresAt]);
        result.refreshed += 1;
      } catch (error) {
        const safe = sanitizedError(error);
        await client.query(`UPDATE buyin_authorizations SET status='refresh_failed',last_error_code=$2,last_error_message=$3,updated_at=now() WHERE id=$1`,
          [row.id, safe.code, safe.message]);
        if (row.platformConnectionId) await client.query(`UPDATE platform_connections SET auth_state='refresh_failed',last_error=$2,updated_at=now() WHERE id=$1`,
          [row.platformConnectionId, safe.code]);
        result.failed += 1;
      }
    }
    return result;
  });
}

export function registerBuyinConnectionRoutes(app: FastifyInstance, adapter: BuyinSelectedAllianceAdapter = buyinSelectedAllianceAdapter) {
  app.get('/api/v1/buyin-connection', async (request, reply) => {
    const user = await tenantAdmin(request);
    reply.header('Cache-Control', 'private, no-store');
    return ok(request, view(await authorizationForWorkspace(user.workspaceId)));
  });

  app.post('/api/v1/buyin-connection/authorize', async (request, reply) => {
    const user = await tenantAdmin(request);
    reply.header('Cache-Control', 'private, no-store');
    return ok(request, await beginAuthorization({ workspaceId: user.workspaceId, actorId: user.id, requestId: request.requestId, adapter }));
  });

  app.get<{ Querystring: { state?: string; code?: string; error?: string } }>('/api/v1/buyin-connection/callback', async (request, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    const state = request.query.state;
    if (!state || state.length > 512) return reply.redirect(resultRedirect('error'));
    let transaction: { id: string; workspaceId: string; requestedBy: string };
    try { transaction = await consumeTransaction(state); }
    catch { return reply.redirect(resultRedirect('error')); }
    if (request.query.error || !request.query.code || request.query.code.length > 4096) {
      await recordCallbackFailure(transaction.id, transaction.workspaceId, transaction.requestedBy, request.requestId, new Error('BUYIN_AUTHORIZATION_CODE_REQUIRED'));
      return reply.redirect(resultRedirect('error'));
    }
    try {
      const exchange = await adapter.exchangeAuthorizationCode({ code: request.query.code, redirectUri: callbackUrl() });
      const capabilities = await adapter.verifyCapabilities(exchange.credentials);
      await saveAuthorization({ transactionId: transaction.id, workspaceId: transaction.workspaceId, actorId: transaction.requestedBy, requestId: request.requestId, exchange, capabilities: normalizedCapabilities(capabilities) });
      return reply.redirect(resultRedirect(capabilities.productSearch ? 'connected' : 'permission_missing'));
    } catch (error) {
      await recordCallbackFailure(transaction.id, transaction.workspaceId, transaction.requestedBy, request.requestId, error);
      return reply.redirect(resultRedirect('error'));
    }
  });

  app.post('/api/v1/buyin-connection/verify', async (request, reply) => {
    const user = await tenantAdmin(request);
    reply.header('Cache-Control', 'private, no-store');
    return withTransaction(async client => {
    await lockWorkspace(client, user.workspaceId);
    await requireActiveAdministrator(client, user.workspaceId, user.id);
    const row = (await client.query<AuthorizationRow>(`SELECT ${authorizationFields} FROM buyin_authorizations WHERE workspace_id=$1 FOR UPDATE`, [user.workspaceId])).rows[0];
    if (!row || row.status === 'revoked') throw new HttpError(409, 'BUYIN_NOT_CONNECTED', '当前工作区尚未连接百应');
    try {
      if (!row.accessTokenExpiresAt || Date.parse(row.accessTokenExpiresAt) <= Date.now()) throw new Error('BUYIN_AUTHORIZATION_EXPIRED');
      const capabilities = normalizedCapabilities(await adapter.verifyCapabilities(credentialsFrom(row)));
      const status: AuthorizationStatus = capabilities.productSearch ? 'connected' : 'permission_missing';
      await client.query(`UPDATE buyin_authorizations SET status=$2,capabilities=$3::jsonb,last_verified_at=now(),
        last_error_code=$4,last_error_message=$5,updated_at=now() WHERE workspace_id=$1`,
      [user.workspaceId, status, JSON.stringify(capabilities), status === 'permission_missing' ? 'BUYIN_PRODUCT_PERMISSION_MISSING' : null,
        status === 'permission_missing' ? '当前百应授权未开放商品检索权限，请重新授权' : null]);
      await audit(client, user.workspaceId, user.id, 'buyin.authorization.verify', 'buyin_authorization', row.id, request.requestId);
      return ok(request, view({ ...row, status, capabilities, lastVerifiedAt: new Date().toISOString(), lastErrorCode: null, lastErrorMessage: status === 'permission_missing' ? '当前百应授权未开放商品检索权限，请重新授权' : null }));
    } catch (error) {
      const safe = sanitizedError(error);
      await client.query(`UPDATE buyin_authorizations SET status='refresh_failed',last_error_code=$2,last_error_message=$3,updated_at=now() WHERE workspace_id=$1`,
        [user.workspaceId, safe.code, safe.message]);
      return ok(request, view({ ...row, status: 'refresh_failed', lastErrorCode: safe.code, lastErrorMessage: safe.message }));
    }
    });
  });

  app.delete('/api/v1/buyin-connection', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = await tenantAdmin(request);
    return ok(request, await disconnect(user.workspaceId, user.id, request.requestId, adapter));
  });
}
