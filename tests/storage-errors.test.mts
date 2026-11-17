import assert from 'node:assert/strict';
import { test } from 'node:test';
import { storageOperationError } from '../apps/server/src/infrastructure/storage-errors.js';
test('storage failures distinguish capacity, permission and availability without leaking internals', () => {
  for (const code of ['XMinioStorageFull', 'ENOSPC', 'InsufficientStorage']) {
    const cause = { code, message: 'secret/path' };
    const error = storageOperationError(cause);
    assert.equal(error.code, 'STORAGE_CAPACITY_EXCEEDED');
    assert.equal(error.statusCode, 503);
    assert.equal(error.cause, cause);
    assert.doesNotMatch(error.message, /secret/);
    assert.equal(storageOperationError(error), error);
  }
  assert.equal(storageOperationError({ name: 'AccessDenied' }).code, 'STORAGE_ACCESS_DENIED');
  assert.equal(storageOperationError(new Error('STORAGE_CREDENTIALS_NOT_CONFIGURED')).code, 'STORAGE_ACCESS_DENIED');
  assert.equal(storageOperationError({ $metadata: { httpStatusCode: 403 } }).code, 'STORAGE_ACCESS_DENIED');
  assert.equal(storageOperationError(new Error('socket failed')).code, 'STORAGE_UNAVAILABLE');
});
