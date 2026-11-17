import assert from 'node:assert/strict';
import { test } from 'node:test';
import { productBriefView, productMainImageUrl, readMainProductImage, resolveProductReferenceImages } from '../apps/server/src/modules/fission-product-reference.ts';
import { catalogueProductMetadata } from '../apps/server/src/modules/product-selection/csv-periods.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/3XcAAAAASUVORK5CYII=', 'base64');
const mainUrl = 'https://images.example/cup.png';

test('fallback uses the normalized product main image, with verified image type', async () => {
  const images = await resolveProductReferenceImages([], '//images.example/cup.png', async () => assert.fail('no uploads to read'),
    (url) => readMainProductImage(url, async value => { assert.equal(value, mainUrl); return png; }));
  assert.deepEqual(images, [{ bytes: png, mimeType: 'image/png' }]);
});

test('uploaded images win without fetching the main image', async () => {
  const uploads = [{ bytes: png, mimeType: 'image/png' }];
  assert.equal(await resolveProductReferenceImages(['picture'], mainUrl, async ids => {
    assert.deepEqual(ids, ['picture']); return uploads;
  }, async () => assert.fail('must not fetch main image')), uploads);
});

test('missing, unsupported and failed main image downloads give a useful error', async () => {
  assert.equal(productMainImageUrl('https://user:pass@images.example/cup.png'), undefined);
  await assert.rejects(readMainProductImage(undefined), /商品主图不可用/);
  await assert.rejects(readMainProductImage(mainUrl, async () => Buffer.from('<html>')), /商品主图不可用/);
  await assert.rejects(readMainProductImage(mainUrl, async () => { throw new Error('private network detail'); }), { message: '商品主图不可用，请上传真实商品参考图' });
});

test('main image changes invalidate fallback revisions, not upload-based revisions', () => {
  const fissionProductBrief = { revision: 'saved-revision', imageAssetIds: [] };
  const view = (imageUrl: string, imageAssetIds: string[]) => productBriefView('Cup', { imageUrl, fissionProductBrief: { ...fissionProductBrief, imageAssetIds } });
  assert.equal(view(mainUrl, []).revision, view('//images.example/cup.png', []).revision);
  assert.notEqual(view(mainUrl, []).revision, view(mainUrl + '?new', []).revision);
  assert.equal(view(mainUrl, ['picture']).revision, view(mainUrl + '?new', ['picture']).revision);
  assert.equal(view('data:image/png;base64,example', []).hasMainImage, false);
});

test('catalogue metadata never publishes workspace-owned image snapshots or private briefs', () => {
  const privateFields = { mainImageCache: { assetId: 'private-image', sourceHash: 'hash' }, fissionProductBrief: { revision: 'private' } };
  const metadata = { ...privateFields, imageUrl: mainUrl, csvPeriods: { '7d': { metadata: { ...privateFields, imageUrl: mainUrl }, metrics: { sales: 2 } } } };
  assert.deepEqual(catalogueProductMetadata(metadata), { imageUrl: mainUrl, csvPeriods: { '7d': { metadata: { imageUrl: mainUrl }, metrics: { sales: 2 } } } });
  assert.ok(metadata.mainImageCache, 'source metadata is not mutated');
});
