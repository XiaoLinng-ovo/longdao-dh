import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAiIntelligence } from '../apps/server/src/modules/adflow-intelligence.ts';

test('partial model advice preserves rule-based audience fields when merged', () => {
  const suggestion = normalizeAiIntelligence({ audience: { coreInterests: ['测试兴趣'] } });
  const audience = { primaryAudience: '类目基准建议', genderRatio: 72, ...suggestion.audience };
  assert.equal(audience.primaryAudience, '类目基准建议');
  assert.equal(audience.genderRatio, 72);
  assert.deepEqual(audience.coreInterests, ['测试兴趣']);
});

test('model advice preserves a valid zero female ratio', () => {
  assert.equal(normalizeAiIntelligence({ audience: { genderRatio: 0 } }).audience?.genderRatio, 0);
});

test('invalid and absent model audience values do not overwrite existing fields', () => {
  for (const genderRatio of [undefined, null, '', 'invalid']) {
    const normalized = normalizeAiIntelligence({ audience: { genderRatio, primaryAudience: '  ' } });
    assert.equal(Object.hasOwn(normalized.audience ?? {}, 'genderRatio'), false);
    assert.equal(Object.hasOwn(normalized.audience ?? {}, 'primaryAudience'), false);
  }
});
