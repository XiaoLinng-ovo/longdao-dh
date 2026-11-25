import { randomUUID } from 'node:crypto';
import { getObjectStorage } from '../infrastructure/storage.js';
import { StorageOperationError, storageOperationError } from '../infrastructure/storage-errors.js';

/** A small write/read/delete probe, not a capacity reservation for the eventual videos. */
export async function preflightOriginalStorage(input: { workspaceId: string; taskId: string }) {
  const storage = getObjectStorage();
  const bucket = storage.defaultBucket;
  const objectKey = `${input.workspaceId}/generation-preflight/${input.taskId}/${randomUUID()}.txt`;
  const body = Buffer.from('longdao-generation-storage-preflight-v1');
  let failure: StorageOperationError | undefined;
  try {
    await storage.putObject({ bucket, objectKey, body, mimeType: 'text/plain', cacheControl: 'no-store' });
    const saved = await storage.readObject(bucket, objectKey, body.length);
    if (!saved.equals(body)) throw new Error('STORAGE_PREFLIGHT_READBACK_MISMATCH');
  } catch (error) {
    failure = storageOperationError(error);
  } finally {
    // A failed PUT can still have reached storage. Delete only this invocation's random key.
    let cleaned = false;
    try { cleaned = await storage.deleteObject(bucket, objectKey); } catch { /* Report cleanup failure below. */ }
    if (!cleaned && !failure) {
      failure = new StorageOperationError('STORAGE_PREFLIGHT_CLEANUP_FAILED', '生成前存储检查无法清理测试对象，请联系管理员检查存储删除权限后重试', undefined);
    }
  }
  if (failure) {
    throw new StorageOperationError(failure.code,
      `生成前存储检查未通过：${failure.message}；本次尚未开始新的配音或视频生成，原有镜头及服务商任务号保留`, failure);
  }
}
