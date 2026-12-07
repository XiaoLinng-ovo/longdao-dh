import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scriptQuoteMatcher } from '../apps/server/src/infrastructure/script-quote-evidence.ts';

test('quotes match decoded nested text with newlines, quotes, tabs and literal backslashes', () => {
  for (const text of ['first\nsecond', 'say "hello"', 'first\tsecond', 'C:\\clips\\new', 'literal \\n']) {
    const hasQuote = scriptQuoteMatcher(JSON.parse(JSON.stringify({ shots: [{ voiceover: text }] })));
    assert.equal(hasQuote(text), true);
    assert.equal(hasQuote('invented words'), false);
  }
  assert.equal(scriptQuoteMatcher({ text: 'first\r\nsecond\rthird' })('first\nsecond\nthird'), true);
  assert.equal(scriptQuoteMatcher({ text: 'first\nsecond' })('first\r\nsecond'), true);
});

test('quotes cannot use keys, JSON syntax, cross-field joins or rewritten text as evidence', () => {
  const hasQuote = scriptQuoteMatcher({ voiceover: 'first', subtitle: 'second', nested: [null, 12, true] });
  for (const quote of ['voiceover', 'firstsecond', 'first\nsecond', '12', 'true', '"first","subtitle":"second"', '', ' \n ']) {
    assert.equal(hasQuote(quote), false, quote);
  }
  assert.equal(scriptQuoteMatcher({ text: 'first second' })('firstsecond'), false);
  assert.equal(scriptQuoteMatcher({ text: 'literal \\n' })('literal \n'), false);
  assert.equal(scriptQuoteMatcher({ text: '100元' })('1000元'), false);
});
