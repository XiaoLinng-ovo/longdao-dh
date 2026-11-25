import type { FastifyInstance } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, audit, idParams, uuidSchema, workspaceUser, writerRoles } from '../infrastructure/http.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { RequestTimeoutError } from '../infrastructure/request-deadline.js';
import { referenceImageEdit, type ReferenceImageMessage } from '../infrastructure/ai-providers/reference-image.js';
import { ok } from '../types.js';

type Conversation = { id: string; messages: ReferenceImageMessage[] };
type Input = { requestId: string; action: 'edit'; text: string; imageAssetId?: string };
const storage = getObjectStorage();
const maxImageBytes = 8 * 1024 * 1024;
const fields = 'id, messages';

async function loadImage(workspaceId: string, assetId: string) {
  const asset = (await query<{ bucket: string; object_key: string; mime_type: string }>(
    "SELECT bucket, object_key, mime_type FROM assets WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND status='ready' AND asset_type='image' AND mime_type IN ('image/png','image/jpeg','image/webp') AND byte_size BETWEEN 1 AND $3 AND source_asset_id IS NULL AND COALESCE(metadata->>'kind','') NOT IN ('analysis-frame','appeal-private')",
    [assetId, workspaceId, maxImageBytes]))?.rows[0];
  if (!asset) throw new HttpError(404, 'REFERENCE_IMAGE_NOT_FOUND', '图片不存在、不可用或不属于当前工作区，请重新上传');
  const bytes = await storage.readObject(asset.bucket, asset.object_key, maxImageBytes);
  try { await sharp(bytes, { limitInputPixels: 4096 * 4096 }).metadata(); }
  catch { throw new HttpError(400, 'REFERENCE_IMAGE_INVALID', '图片无法读取或尺寸超过 4096 × 4096，请重新上传'); }
  return { bytes, mimeType: asset.mime_type };
}

export async function registerReferenceImageOptimizationRoutes(app: FastifyInstance) {
  app.post('/api/v1/reference-image-conversations', async request => {
    const user = await workspaceUser(request, writerRoles);
    const count = (await query<{ total: string }>('SELECT count(*) AS total FROM reference_image_conversations WHERE user_id=$1 AND created_at > now() - interval \'1 day\'', [user.id]))?.rows[0];
    if (Number(count?.total) >= 100) throw new HttpError(429, 'REFERENCE_IMAGE_LIMIT', '今日优化会话过多，请稍后再试');
    const result = await query<Conversation>('INSERT INTO reference_image_conversations(workspace_id,user_id) VALUES($1,$2) RETURNING ' + fields, [user.workspaceId, user.id]);
    return ok(request, result!.rows[0]);
  });

  app.get<{ Params: { id: string } }>('/api/v1/reference-image-conversations/:id', { schema: { params: idParams } }, async request => {
    const user = await workspaceUser(request, writerRoles);
    const conversation = (await query<Conversation>('SELECT ' + fields + ' FROM reference_image_conversations WHERE id=$1 AND workspace_id=$2 AND user_id=$3', [request.params.id, user.workspaceId, user.id]))?.rows[0];
    if (!conversation) throw new HttpError(404, 'REFERENCE_IMAGE_CONVERSATION_NOT_FOUND', '优化记录不存在');
    return ok(request, conversation);
  });

  app.post<{ Params: { id: string }; Body: Input }>('/api/v1/reference-image-conversations/:id/messages', {
    preValidation: async request => {
      if (request.body && typeof request.body === 'object' && Object.keys(request.body).some(key => !['requestId', 'action', 'text', 'imageAssetId'].includes(key))) {
        throw new HttpError(400, 'REFERENCE_IMAGE_INVALID_INPUT', '优化请求只接受文字和图片，不接受客户端提供的对话历史或模型配置');
      }
    },
    schema: { params: idParams, body: { type: 'object', required: ['requestId', 'action', 'text'], additionalProperties: false,
      properties: { requestId: uuidSchema, action: { type: 'string', const: 'edit' }, text: { type: 'string', minLength: 1, maxLength: 2000 }, imageAssetId: uuidSchema } } },
  }, async request => {
    const user = await workspaceUser(request, writerRoles);
    const input = request.body, id = request.params.id;
    if (!input.text.trim()) throw new HttpError(400, 'REFERENCE_IMAGE_TEXT_REQUIRED', '请输入修改要求');
    const fingerprint = createHash('sha256').update(JSON.stringify([input.action, input.text.trim(), input.imageAssetId ?? null])).digest('hex');
    // Claim under a short DB lock. Never hold a transaction during an upstream model call.
    const claim = await withTransaction(async client => {
      const conversation = (await client.query<Conversation>('SELECT ' + fields + ' FROM reference_image_conversations WHERE id=$1 AND workspace_id=$2 AND user_id=$3 FOR UPDATE', [id, user.workspaceId, user.id])).rows[0];
      if (!conversation) throw new HttpError(404, 'REFERENCE_IMAGE_CONVERSATION_NOT_FOUND', '优化对话不存在');
      await client.query("UPDATE reference_image_requests SET status='failed', error_message='上次请求已超时，未自动重试；请检查对话结果后重新发送' WHERE conversation_id=$1 AND status='processing' AND created_at < now() - interval '5 minutes'", [id]);
      const previous = (await client.query<{ fingerprint: string; status: string; result: Conversation; error_message: string }>('SELECT * FROM reference_image_requests WHERE conversation_id=$1 AND request_id=$2', [id, input.requestId])).rows[0];
      if (previous) {
        if (previous.fingerprint !== fingerprint) return { error: new HttpError(409, 'REFERENCE_IMAGE_REQUEST_CONFLICT', '请求内容已改变，请重新发送') };
        if (previous.status === 'completed') return { result: previous.result };
        return { error: new HttpError(409, 'REFERENCE_IMAGE_REQUEST_' + previous.status.toUpperCase(), previous.status === 'processing' ? '图片请求仍在处理中，请稍后重试以读取结果' : previous.error_message) };
      }
      const active = await client.query("SELECT 1 FROM reference_image_requests WHERE conversation_id=$1 AND status='processing'", [id]);
      if (active.rowCount) return { error: new HttpError(409, 'REFERENCE_IMAGE_BUSY', '当前图片仍在处理中，请稍后再试') };
      if (conversation.messages.length >= 40) return { error: new HttpError(409, 'REFERENCE_IMAGE_CONVERSATION_FULL', '本轮优化已达上限，请开启新一轮优化') };
      // Serialize each user's allowance across conversations without holding the lock during generation.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['reference-image:' + user.id]);
      const counts = (await client.query<{ total: string; edits: string }>("SELECT count(*) AS total, count(*) FILTER (WHERE r.action='edit') AS edits FROM reference_image_requests r JOIN reference_image_conversations c ON c.id=r.conversation_id WHERE c.user_id=$1 AND r.created_at > now() - interval '1 hour'", [user.id])).rows[0];
      if (Number(counts.total) >= 60 || (input.action === 'edit' && Number(counts.edits) >= 20)) return { error: new HttpError(429, 'REFERENCE_IMAGE_LIMIT', '图片优化请求过于频繁，请稍后再试') };
      await client.query("INSERT INTO reference_image_requests(conversation_id,request_id,fingerprint,action,status) VALUES($1,$2,$3,$4,'processing')", [id, input.requestId, fingerprint, input.action]);
      return { conversation };
    });
    if (claim.error) throw claim.error;
    if (claim.result) return ok(request, claim.result);
    const conversation = claim.conversation!;
    let stored: { bucket: string; objectKey: string } | undefined;
    try {
      const imageId = input.imageAssetId ?? [...conversation.messages].reverse().find(message => message.imageAssetId)?.imageAssetId;
      if (!imageId) throw new HttpError(400, 'REFERENCE_IMAGE_REQUIRED', '请先上传或选择一张图片');
      const image = await loadImage(user.workspaceId, imageId);
      const messages = [...conversation.messages, { id: randomUUID(), role: 'user' as const, text: input.text.trim(), ...(imageId ? { imageAssetId: imageId } : {}) }];
      const generated = await referenceImageEdit(user.workspaceId, messages, image);
      stored = await storage.putObject({ objectKey: user.workspaceId + '/reference-optimized/' + randomUUID() + '.png', body: generated.bytes, mimeType: generated.mimeType });
      const assistant: ReferenceImageMessage = { id: randomUUID(), role: 'assistant', text: '图片已优化，请对比原图与结果，确认商品外观无误后再使用。', imageAssetId: randomUUID() };
      const result = { id, messages: [...messages, assistant] };
      await withTransaction(async client => {
        const pending = await client.query("SELECT 1 FROM reference_image_requests WHERE conversation_id=$1 AND request_id=$2 AND status='processing' FOR UPDATE", [id, input.requestId]);
        if (!pending.rowCount) throw new HttpError(409, 'REFERENCE_IMAGE_REQUEST_EXPIRED', '本次请求已过期，请重新检查结果');
        if (stored && generated) await client.query("INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,checksum,status,metadata) VALUES($1,$2,$3,$4,$5,'image',$6,$7,$8,'ready',$9::jsonb)",
          [assistant.imageAssetId, user.workspaceId, storage.storageProvider, stored.bucket, stored.objectKey, generated.mimeType, generated.bytes.length, createHash('sha256').update(generated.bytes).digest('hex'), JSON.stringify({ kind: 'reference-optimized', originalAssetId: imageId, conversationId: id, model: generated.model })]);
        await client.query('UPDATE reference_image_conversations SET messages=$2::jsonb, updated_at=now() WHERE id=$1', [id, JSON.stringify(result.messages)]);
        await client.query("UPDATE reference_image_requests SET status='completed', result=$3::jsonb WHERE conversation_id=$1 AND request_id=$2", [id, input.requestId, JSON.stringify(result)]);
        await audit(client, user.workspaceId, user.id, 'reference-image.' + input.action, 'reference-image-conversation', id, request.requestId);
      });
      return ok(request, result);
    } catch (cause) {
      if (stored) await storage.deleteObject(stored.bucket, stored.objectKey).catch(() => {});
      const error = cause instanceof HttpError ? cause : new HttpError(502, 'REFERENCE_IMAGE_FAILED', cause instanceof RequestTimeoutError
        ? '模型处理超时，未自动重试；请稍后重新发送' : '图片优化暂时失败，请检查图片或联系管理员检查模型连接');
      await query("UPDATE reference_image_requests SET status='failed', error_message=$3 WHERE conversation_id=$1 AND request_id=$2 AND status='processing'", [id, input.requestId, error.message]);
      throw error;
    }
  });
}
