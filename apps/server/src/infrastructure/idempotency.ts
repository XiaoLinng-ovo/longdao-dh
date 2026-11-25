import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { query } from './postgres.js';
import { HttpError, workspaceUser } from './http.js';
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
    await query(
      `UPDATE idempotency_records
          SET response_status=$7, response_body=$8::jsonb, expires_at=now() + interval '24 hours', created_at=now()
        WHERE workspace_id=$1 AND user_id=$2 AND http_method=$3 AND request_path=$4 AND idempotency_key=$5 AND request_hash=$6`,
      [meta.workspaceId, meta.userId, meta.method, meta.path, meta.key, meta.requestHash, reply.statusCode, JSON.stringify(responseBody)],
    );
  } catch (error) {
    request.log.error({ err: error }, 'failed to persist idempotency response');
  }

  return payload;
}
