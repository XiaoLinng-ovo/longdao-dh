import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ok, fail } from '../apps/server/src/types.ts';
import { HttpError, pageResult } from '../apps/server/src/infrastructure/http.ts';

const request = { requestId: 'req-test-123' } as any;

function makeReply() {
  return {
    _status: 0,
    code(s: number) {
      this._status = s;
      return this;
    },
  } as any;
}

test('ok() returns the unified success envelope', () => {
  assert.deepEqual(ok(request, { a: 1 }), {
    data: { a: 1 },
    error: null,
    requestId: 'req-test-123',
  });
});

test('fail() returns an error envelope and sets the reply status to 404', () => {
  const reply = makeReply();
  const response = fail(request, reply, 404, 'NOT_FOUND');

  assert.equal(response.data, null);
  assert.equal(response.error.code, 'NOT_FOUND');
  assert.equal(response.error.message, 'NOT_FOUND');
  assert.equal(response.requestId, 'req-test-123');
  assert.equal(reply._status, 404);
});

test('fail() uses the supplied message and sets the reply status to 400', () => {
  const reply = makeReply();
  const response = fail(request, reply, 400, 'INVALID_REQUEST', 'bad input');

  assert.equal(response.error.code, 'INVALID_REQUEST');
  assert.equal(response.error.message, 'bad input');
  assert.equal(reply._status, 400);
});

test('HttpError stores statusCode, code, and default/custom message', () => {
  const forbidden = new HttpError(403, 'FORBIDDEN');
  assert.equal(forbidden.statusCode, 403);
  assert.equal(forbidden.code, 'FORBIDDEN');
  assert.equal(forbidden.message, 'FORBIDDEN');

  const conflict = new HttpError(409, 'X', 'custom');
  assert.equal(conflict.message, 'custom');
});

test('pageResult() computes pagination metadata for a middle page', () => {
  const result = pageResult([1, 2, 3], 10, 1, 3);

  assert.equal(result.total, 10);
  assert.equal(result.pageInfo.page, 1);
  assert.equal(result.pageInfo.pageSize, 3);
  assert.equal(result.pageInfo.totalPages, 4);
  assert.equal(result.pageInfo.hasNextPage, true);
  assert.equal(result.pageInfo.hasPreviousPage, false);
});

test('pageResult() handles an empty result set', () => {
  const result = pageResult([], 0, 1, 20);

  assert.equal(result.pageInfo.totalPages, 0);
  assert.equal(result.pageInfo.hasNextPage, false);
  assert.equal(result.pageInfo.hasPreviousPage, false);
});

test('pageResult() marks the last page correctly', () => {
  const result = pageResult([1], 21, 2, 20);

  assert.equal(result.pageInfo.totalPages, 2);
  assert.equal(result.pageInfo.hasNextPage, false);
  assert.equal(result.pageInfo.hasPreviousPage, true);
});
