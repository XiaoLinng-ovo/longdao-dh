import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { readPluginExtensionId } from '../apps/server/src/modules/buyin-plugin-browser.ts';
import {
  DEFAULT_BUYIN_COLLECTION_CONFIG,
  nextShanghaiRun,
  normalizeBuyinCollectionConfig,
  readBuyinVideoArchiveConfig,
  pluginBrowserEndpoint,
} from '../apps/server/src/modules/buyin-collection.ts';

test('plugin collection requires the explicit local persistent browser, never the temporary login', () => {
  assert.throws(() => pluginBrowserEndpoint({}), /BUYIN_COLLECTOR_CDP_URL/);
  assert.equal(pluginBrowserEndpoint({ BUYIN_COLLECTOR_CDP_URL: 'http://127.0.0.1:9222/' }), 'http://127.0.0.1:9222');
  for (const endpoint of ['https://127.0.0.1:9222', 'http://example.com:9222', 'http://user:pass@127.0.0.1:9222', 'http://127.0.0.1:9222/path']) {
    assert.throws(() => pluginBrowserEndpoint({ BUYIN_COLLECTOR_CDP_URL: endpoint }));
  }
  assert.throws(() => pluginBrowserEndpoint({ BUYIN_COLLECTOR_CDP_URL: 'http://127.0.0.1:9222', BUYIN_COLLECTOR_HEADLESS: 'true' }), /HEADLESS/);
});

test('plugin download history requires a deployment-supplied Chromium extension ID', () => {
  const id = 'abcdefghijklmnop'.repeat(2);
  assert.equal(readPluginExtensionId({}), undefined);
  assert.equal(readPluginExtensionId({ BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID: ' ' }), undefined);
  assert.equal(readPluginExtensionId({ BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID: ` ${id} ` }), id);
  for (const value of [id.slice(1), id.toUpperCase(), `${id.slice(1)}q`, `chrome-extension://${id}/`]) {
    assert.throws(() => readPluginExtensionId({ BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID: value }),
      /BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID_INVALID/);
  }
});

test('normalizes collector configuration without accepting invalid collection limits', () => {
  const normalized = normalizeBuyinCollectionConfig({
    industries: '  apparel  ',
    subcategories: '',
    productsPerTarget: 0,
    videosPerProduct: 101,
    creatorLevel: '',
    timeRange: 'invalid',
    sort: 'invalid',
    refreshList: 'true',
  });

  assert.deepEqual(normalized, {
    ...DEFAULT_BUYIN_COLLECTION_CONFIG,
    industries: 'apparel',
  });

  assert.deepEqual(normalizeBuyinCollectionConfig({
    productsPerTarget: 12,
    videosPerProduct: 8,
    timeRange: '3',
    sort: '1',
    refreshList: false,
  }), {
    ...DEFAULT_BUYIN_COLLECTION_CONFIG,
    productsPerTarget: 12,
    videosPerProduct: 8,
    timeRanges: ['3'],
    sort: '1',
    refreshList: false,
  });

  assert.deepEqual(normalizeBuyinCollectionConfig({ timeRanges: ['4', '3', 'invalid'] }), {
    ...DEFAULT_BUYIN_COLLECTION_CONFIG,
    timeRanges: ['4', '3'],
  });
});

test('retains the explicit per-product mode and exact selected category', () => {
  const normalized = normalizeBuyinCollectionConfig({ deliveryMode: 'per-product-v1', industries: '13', subcategories: '1000000724' });
  assert.equal(normalized.deliveryMode, 'per-product-v1');
  assert.equal(normalized.industries, '13');
  assert.equal(normalized.subcategories, '1000000724');
});

test('calculates the next daily run at 07:00 Asia/Shanghai', () => {
  assert.equal(
    nextShanghaiRun(7, new Date('2026-11-01T22:59:00.000Z')).toISOString(),
    '2026-11-01T23:00:00.000Z',
  );
  assert.equal(
    nextShanghaiRun(7, new Date('2026-11-02T00:00:00.000Z')).toISOString(),
    '2026-11-02T23:00:00.000Z',
  );
});

test('reads optional video archive settings without enabling media capture by default', () => {
  assert.deepEqual(readBuyinVideoArchiveConfig({}), {
    enabled: false,
    browserQueue: false,
    root: resolve('incoming/buyin-media'),
    localRoot: undefined,
    dysyncUrl: undefined,
    download: false,
    limit: undefined,
    confirmedRights: false,
    serviceUserId: undefined,
  });
  assert.deepEqual(readBuyinVideoArchiveConfig({
    BUYIN_COLLECTOR_VIDEO_ARCHIVE_ENABLED: 'true',
    BUYIN_COLLECTOR_VIDEO_ARCHIVE_BROWSER_QUEUE: 'true',
    BUYIN_COLLECTOR_VIDEO_ARCHIVE_CONFIRMED_RIGHTS: 'true',
    BUYIN_COLLECTOR_VIDEO_ARCHIVE_ROOT: 'D:/media',
    BUYIN_COLLECTOR_VIDEO_ARCHIVE_DYSYNC_URL: 'http://127.0.0.1:10101',
    BUYIN_COLLECTOR_VIDEO_ARCHIVE_DOWNLOAD: 'true',
    BUYIN_COLLECTOR_VIDEO_ARCHIVE_LIMIT: '25',
    BUYIN_COLLECTOR_VIDEO_ARCHIVE_USER_ID: 'operator-id',
  }), {
    enabled: true,
    browserQueue: true,
    root: resolve('D:/media'),
    localRoot: undefined,
    dysyncUrl: 'http://127.0.0.1:10101',
    download: true,
    limit: 25,
    confirmedRights: true,
    serviceUserId: 'operator-id',
  });
});
