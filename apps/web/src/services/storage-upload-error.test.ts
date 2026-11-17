
  it('translates historical minimum-drive-threshold failures without changing unrelated errors', () => {
    expect(storageFailureMessage('Storage backend has reached its minimum free drive threshold. Please delete a few objects to proceed.')).toContain('存储空间不足');
    expect(storageFailureMessage('页面未提供下载入口')).toBe('页面未提供下载入口');
  });
import { describe, expect, it } from 'vitest';
import { storageFailureMessage, storageUploadError } from './storage-upload-error';
describe('storageUploadError', () => {
  it('explains MinIO capacity errors without exposing the XML body', async () => {
    const error = await storageUploadError(new Response('<Error><Code>XMinioStorageFull</Code><Message>private-storage-path</Message></Error>', { status: 507 }));
    expect(error.message).toContain('存储空间不足');
    expect(error.message).not.toContain('private-storage-path');
  });
  it('handles expired authorization and non-XML failures', async () => {
    expect((await storageUploadError(new Response('', { status: 403 }))).message).toContain('授权');
    expect((await storageUploadError(new Response('gateway failure', { status: 502 }))).message).toContain('尚未创建可用素材');
  });
});
