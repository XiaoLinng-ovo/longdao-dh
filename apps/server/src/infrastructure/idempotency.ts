import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { query, withTransaction } from './postgres.js';
import { HttpError, platformWorkspaceUser, workspaceUser } from './http.js';
import { getSessionUser } from './session.js';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

type IdempotencyMeta = {
  key: string;
  requestHash: string;
  workspaceId: string;
  userId: string;
  method: string;
  path: string;
};

type IdempotencyRow = {
  request_hash: string;
  response_status: number;
  response_body: unknown;
};

declare module 'fastify' {
  interface FastifyRequest {
    idempotencyMeta?: IdempotencyMeta;
  }
}

function hashBody(body: unknown) {
  return createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex');
}

function normalizePath(url: string) {
  return url.split('?')[0] ?? url;
}

export async function idempotencyPreHandler(request: FastifyRequest, reply: FastifyReply) {
  // Interactive login sessions must reauthenticate and must never persist screenshots.
  if (/^\/api\/v1\/(?:(?:buyin|video)-browser-login|buyin-plugin-desktop)(?:\/|$)/.test(normalizePath(request.url))) return;
  if (/^\/api\/v1\/buyin-collections(?:\/|$)/.test(normalizePath(request.url))) await platformWorkspaceUser(request);
  // Private binary reads must authenticate afresh, never replay a stored JSON response after revocation.
  if (request.method==='POST' && request.routeOptions.url==='/api/v1/fission-pipeline/output-candidates/:id/preview') return;
  const key = request.headers['idempotency-key'];
  if (!key || typeof key !== 'string' || !WRITE_METHODS.has(request.method) || !request.url.startsWith('/api/v1/')) return;
  if(request.url.startsWith('/api/v1/fission-batches'))await workspaceUser(request);

  if (key.length < 1 || key.length > 128) throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY');

  const user = await getSessionUser(request);
  if (!user?.workspaceId || !user.id) return;

  const path = normalizePath(request.url);
  const requestHash = hashBody(request.body);
  const meta: IdempotencyMeta = {
    key,
    requestHash,
    workspaceId: user.workspaceId,
    userId: user.id,
    method: request.method,
    path,
  };

  const existing = await query<IdempotencyRow>(
    `SELECT request_hash, response_status, response_body
       FROM idempotency_records
      WHERE workspace_id=$1 AND user_id=$2 AND http_method=$3 AND request_path=$4 AND idempotency_key=$5 AND expires_at > now()`,
    [meta.workspaceId, meta.userId, meta.method, meta.path, meta.key],
  );

  if (existing?.rows[0]) {
    if (existing.rows[0].request_hash !== meta.requestHash) {
      throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSE', 'The idempotency key was already used with a different request payload.');
    }
    if ((existing.rows[0].response_status as number) === -1) {
      throw new HttpError(409, 'IDEMPOTENCY_IN_PROGRESS', 'The same idempotency request is still being processed.');
    }
    reply.header('x-idempotency-replayed', 'true');
    return reply.code(existing.rows[0].response_status).send(existing.rows[0].response_body);
  }

  await query(
    `INSERT INTO idempotency_records (workspace_id, user_id, http_method, request_path, idempotency_key, request_hash, response_status, response_body, expires_at)
     VALUES($1,$2,$3,$4,$5,$6,-1,'{}'::jsonb, now() + interval '24 hours')
     ON CONFLICT (workspace_id, user_id, http_method, request_path, idempotency_key) DO NOTHING`,
    [meta.workspaceId, meta.userId, meta.method, meta.path, meta.key, meta.requestHash],
  );

  const inserted = await query<IdempotencyRow>(
    `SELECT request_hash, response_status, response_body
       FROM idempotency_records
      WHERE workspace_id=$1 AND user_id=$2 AND http_method=$3 AND request_path=$4 AND idempotency_key=$5`,
    [meta.workspaceId, meta.userId, meta.method, meta.path, meta.key],
  );

  if (inserted?.rows[0] && inserted.rows[0].request_hash !== meta.requestHash) {
    throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSE', 'The idempotency key was already used with a different request payload.');
  }

  request.idempotencyMeta = meta;
}

export async function idempotencyOnSend(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
  const meta = request.idempotencyMeta;
  if (!meta) return payload;

  let responseBody: unknown;
  if (typeof payload === 'string') {
    try { responseBody = JSON.parse(payload); } catch { responseBody = { body: payload }; }
  } else {
    responseBody = payload ?? null;
  }

  try {
    const persist = async (execute: typeof query, status: number, body: unknown) => execute(
      `UPDATE idempotency_records
          SET response_status=$7, response_body=$8::jsonb, expires_at=now() + interval '24 hours', created_at=now()
        WHERE workspace_id=$1 AND user_id=$2 AND http_method=$3 AND request_path=$4 AND idempotency_key=$5 AND request_hash=$6`,
      [meta.workspaceId, meta.userId, meta.method, meta.path, meta.key, meta.requestHash, status, JSON.stringify(body)],
    );
    const table = meta.path === '/api/v1/enterprise/invitations' ? 'enterprise_invitations'
      : meta.path === '/api/v1/platform-billing/invitations' ? 'billing_invitations' : null;
    const data = responseBody && typeof responseBody === 'object' ? (responseBody as { data?: { id?: unknown } }).data : undefined;
    if (table && typeof data?.id === 'string' && /^[a-f0-9-]{36}$/i.test(data.id)) {
      await withTransaction(async client => {
        // Serialize the late response writer with closure; it must not resurrect a cleared cache.
        await client.query('SELECT pg_advisory_xact_lock(86718672)');
        const revoked = (await client.query(
          'SELECT 1 FROM ' + table + ' WHERE id=$1 AND ' + (table === 'enterprise_invitations'
            ? 'revoked_at IS NOT NULL' : 'expires_at<=now()'), [data.id])).rowCount;
        const execute: typeof query = (text, values) => client.query(text, values);
        await persist(execute, revoked ? 410 : reply.statusCode, revoked
          ? { data: null, error: { code: 'INVITATION_INVALID', message: '邀请已失效，请重新创建邀请' } }
          : responseBody);
      });
    } else await persist(query, reply.statusCode, responseBody);
  } catch (error) {
    request.log.error({ err: error }, 'failed to persist idempotency response');
  }

  return payload;
}
