export class StorageOperationError extends Error {
  readonly statusCode = 503;
  constructor(readonly code: string, message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'StorageOperationError';
  }
}

export function storageOperationError(error: unknown): StorageOperationError {
  if (error instanceof StorageOperationError) return error;
  const failure = error as { name?: string; code?: string; Code?: string; message?: string; $metadata?: { httpStatusCode?: number } };
  const code = failure?.code ?? failure?.Code ?? failure?.name ?? '';
  if (['XMinioStorageFull', 'StorageFull', 'InsufficientStorage', 'ENOSPC'].includes(code)
    || /minimum free (?:disk )?space|disk (?:is )?full|not enough space/i.test(failure?.message ?? '')) {
    return new StorageOperationError('STORAGE_CAPACITY_EXCEEDED', '素材存储空间不足，尚未完成入库；请联系管理员扩容或迁移存储后重试', error);
  }
  if (['AccessDenied', 'InvalidAccessKeyId', 'SignatureDoesNotMatch', 'STORAGE_CREDENTIALS_NOT_CONFIGURED'].includes(code) || failure?.message === 'STORAGE_CREDENTIALS_NOT_CONFIGURED' || failure?.$metadata?.httpStatusCode === 403) {
    return new StorageOperationError('STORAGE_ACCESS_DENIED', '素材存储授权异常，请联系管理员检查存储配置后重试', error);
  }
  return new StorageOperationError('STORAGE_UNAVAILABLE', '素材存储服务暂时不可用，请稍后重试', error);
}
