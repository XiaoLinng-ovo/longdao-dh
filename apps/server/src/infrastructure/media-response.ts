import type { FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from './http.js';
import { getObjectStorage } from './storage.js';

export type PreviewObject = { bucket: string; objectKey: string; mimeType: string; byteSize: number | string };

export async function sendMediaPreview(request: FastifyRequest, reply: FastifyReply, asset: PreviewObject) {
  reply.header('Cache-Control', 'private, no-store');
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Accept-Ranges', 'bytes');
  // Only passive media is rendered inline, never HTML or SVG uploads.
  if (!/^(?:video\/(?:mp4|webm|quicktime)|audio\/(?:mpeg|mp4|wav|x-wav|ogg|webm)|image\/(?:jpeg|png|webp|avif|gif))$/.test(asset.mimeType)) {
    throw new HttpError(404, 'MEDIA_NOT_FOUND');
  }
  const range = request.headers.range;
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
    return reply.code(416).header('Content-Range', 'bytes */' + asset.byteSize).send();
  }
  try {
    const object = await getObjectStorage().openObject(asset.bucket, asset.objectKey, range);
    if (object.contentRange) reply.code(206).header('Content-Range', object.contentRange);
    if (object.contentLength !== undefined) reply.header('Content-Length', object.contentLength);
    reply.raw.once('close', () => object.body.destroy());
    return reply.type(asset.mimeType).send(object.body);
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 416) return reply.code(416).header('Content-Range', 'bytes */' + asset.byteSize).send();
    if (status === 404) throw new HttpError(404, 'MEDIA_NOT_FOUND', '素材文件不存在');
    request.log.warn({ err: error }, 'Media preview storage unavailable');
    throw new HttpError(503, 'STORAGE_UNAVAILABLE', '素材暂时无法读取，请稍后重试');
  }
}
