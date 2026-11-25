import assert from 'node:assert/strict';
import { test } from 'node:test';
import { referenceImageInstructions, type ReferenceImageMessage } from '../apps/server/src/infrastructure/ai-providers/reference-image.ts';

const user = (text: string, imageAssetId: string): ReferenceImageMessage => ({ id: text, role: 'user', text, imageAssetId });
const result = (imageAssetId: string): ReferenceImageMessage => ({ id: imageAssetId, role: 'assistant', text: '完成', imageAssetId });
test('iterative image instructions follow selected version ancestry and ignore unrelated branches', () => {
  const history = [user('保留商品', 'original'), result('v1'), user('移除手部残留', 'v1'), result('v2')];
  assert.equal(referenceImageInstructions([...history, user('修复边缘', 'v2')]), '保留商品\n移除手部残留\n修复边缘');
  assert.equal(referenceImageInstructions([...history, user('修改第一版背景', 'v1')]), '保留商品\n修改第一版背景');
  assert.equal(referenceImageInstructions([...history, user('从原图重新优化', 'original')]), '从原图重新优化');
  assert.equal(referenceImageInstructions([...history, user('优化另一张图片', 'other')]), '优化另一张图片');
  assert.equal(referenceImageInstructions([]), '');
});
test('legacy text advice remains readable but is not sent as image editing instructions', () => {
  const legacy: ReferenceImageMessage[] = [user('如何处理图片', 'original'), { id: 'advice', role: 'assistant', text: '旧版对话建议' }];
  assert.equal(referenceImageInstructions([...legacy, user('去除真人', 'original')]), '去除真人');
});
