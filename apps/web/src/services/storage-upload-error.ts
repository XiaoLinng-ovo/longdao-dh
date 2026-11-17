
export function storageFailureMessage(message: string): string {
  return /XMinioStorageFull|minimum free drive threshold|InsufficientStorage|STORAGE_CAPACITY_EXCEEDED/i.test(message)
    ? '素材存储空间不足，尚未完成入库；请联系管理员扩容或迁移存储后重试' : message;
}
export async function storageUploadError(response: Response): Promise<Error> {
  let code = '';
  try {
    const xml = new DOMParser().parseFromString(await response.text(), 'application/xml');
    code = xml.querySelector('Error > Code')?.textContent ?? '';
  } catch { /* Some storage proxies do not return an XML error body. */ }
  if (['XMinioStorageFull', 'StorageFull', 'InsufficientStorage'].includes(code) || response.status === 507) {
    return new Error('素材存储空间不足，尚未完成入库；请联系管理员扩容或迁移存储后重试');
  }
  if (response.status === 403) return new Error('上传授权失效或存储权限异常，请重新选择文件上传；如仍失败，请联系管理员');
  return new Error(`文件上传失败（${response.status}），尚未创建可用素材，请重试`);
}
