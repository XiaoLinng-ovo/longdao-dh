import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// All API requests are intercepted; this test never writes production data or starts paid work.
const origin = process.env.RESOURCE_CENTER_UI_URL ?? 'http://127.0.0.1:5174';
const output = new URL('../artifacts/resource-center-phase-three/', import.meta.url);
await mkdir(output, { recursive: true });
const covers = await Promise.all(['skincare1.jpg', 'skincare2.jpg', 'home.jpg'].map(name => readFile(new URL('../demo/assets/covers/' + name, import.meta.url))));
const movie = await readFile(new URL('../抖音参考视频-de32d7b1-1794899712698.mp4', import.meta.url));
const timestamp = '2026-11-19T01:00:00Z';
const makeItem = (id, title, category = 'image', status = 'ready') => ({ id, title, category, assetId: status === 'pending' ? null : 'qa-' + id, materialId: category === 'image' ? null : 'material-' + id, generationTaskId: category === 'ai-video' ? 'qa-task' : null, variantIndex: category === 'ai-video' ? 1 : null, subtype: null, productId: null, coverUrl: '/api/v1/qa-covers/' + id, savedAt: timestamp, createdAt: timestamp, sources: [{ type: status === 'pending' ? 'favorite' : category === 'ai-video' ? 'generation' : 'upload', id: 'qa-' + id, slot: 'default', createdAt: timestamp }], favorite: status === 'pending', liked: false, width: 720, height: 1280, durationSeconds: category === 'image' ? null : 16, mimeType: category === 'image' ? 'image/jpeg' : 'video/mp4', byteSize: 1024, status, permittedActions: { preview: status === 'ready', download: status === 'ready', openWorkspace: category === 'ai-video' } });
const imageItems = [makeItem('image1', '护肤产品主图'), makeItem('image2', '精华产品细节图'), makeItem('image3', '家居场景参考图')];
const videoItems = [makeItem('video1', '产品展示短视频', 'video'), makeItem('video2', '已收藏的外链视频', 'video', 'pending')];
const aiItems = [makeItem('ai1', '护肤产品裂变成片', 'ai-video')];
imageItems[0].sources.push({type:'snapshot',id:'qa-snapshot',slot:'qa-product:main',createdAt:timestamp});
const all = [...imageItems, ...videoItems, ...aiItems];
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: width > 600 ? 1000 : 844 }, acceptDownloads: true });
    try {
      const page = await context.newPage();
      const errors = [], mutations = [], queries = [];
      let failList = false, failUpload = false;
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const request = route.request(), url = new URL(request.url()), path = url.pathname;
        if (path.startsWith('/api/v1/qa-covers/')) return route.fulfill({ contentType: 'image/jpeg', body: covers[path.endsWith('image2') ? 1 : path.endsWith('image3') ? 2 : 0] });
        if (path.startsWith('/api/v1/assets/') && path.endsWith('/content')) return route.fulfill({ contentType: path.includes('video') ? 'video/mp4' : 'image/jpeg', body: path.includes('video') ? movie : covers[0] });
        if (!['GET', 'HEAD'].includes(request.method())) mutations.push(path);
        let data = { items: [], total: 0 }, status = 200, error = null;
        if (path === '/api/health') data = { status: 'healthy', database: 'connected' };
        else if (path === '/api/auth/me') data = { id: 'qa-user', workspaceId: 'qa-workspace', role: 'brand_operator', email: 'qa@example.invalid', displayName: '测试运营' };
        else if (path === '/api/v1/settings/public') data = { general: { platformName: '龙道智能带货', timezone: 'Asia/Shanghai', currency: 'CNY' } };
        else if (path === '/api/v1/workspaces') data = [{ id: 'qa-workspace', name: '资源中心测试空间' }];
        else if (path === '/api/v1/products') data = [];
        else if (path === '/api/v1/selection-snapshots') data={items:[{id:'qa-snapshot',name:'商品选品快照',productIds:['qa-product'],createdAt:timestamp}],total:1};
        else if (path === '/api/v1/selection-snapshots/qa-snapshot') data={id:'qa-snapshot',name:'商品选品快照',productIds:['qa-product'],createdAt:timestamp,items:[{id:'qa-snapshot-image',productId:'qa-product',productSnapshot:{title:'快照保存时商品名称'},imageAssetId:'qa-image1',archiveStatus:'ready'}]};
        else if (path.startsWith('/api/v1/video-likes/') || path.startsWith('/api/v1/video-favorites/')) {
          const item=all.find(item=>item.materialId===decodeURIComponent(path.split('/').at(-1)));
          const kind=path.includes('/video-likes/')?'like':'favorite', enabled=request.method()==='PUT';
          item[kind==='like'?'liked':'favorite']=enabled;
          item.sources=item.sources.filter(source=>source.type!==kind);
          if(enabled)item.sources.push({type:kind,id:item.materialId,slot:'',createdAt:timestamp});
          data={id:item.materialId,[kind==='like'?'liked':'favorite']:enabled,resourceCenter:enabled?{saved:true,itemId:item.id}:undefined};
        }
        else if (path === '/api/v1/resource-center/summary') data = { categories: { image: 4, video: 2, 'ai-video': 1 }, total: 7 };
        else if (path === '/api/v1/resource-center/items') {
          queries.push(Object.fromEntries(url.searchParams));
          const category = url.searchParams.get('category');
          let items = category === 'image' ? imageItems : category === 'video' ? videoItems : aiItems;
          if (url.searchParams.get('q')) items = [];
          if (url.searchParams.get('source') === 'favorite') items = items.filter(item => item.favorite);
          if (url.searchParams.get('cursor')) items = [imageItems[0], makeItem('image4', '补充商品图')];
          data = { items, total: items.length, pageInfo: { hasMore: category === 'image' && !url.searchParams.get('cursor') && !url.searchParams.get('q'), nextCursor: 'qa-next' } };
          if (failList) { status = 503; error = { message: '测试加载失败' }; }
        } else if (path.startsWith('/api/v1/resource-center/items/')) data = all.find(item => item.id === path.split('/').at(-1));
        else if (path === '/api/v1/assets/images') {
          if (failUpload) { status = 503; error = { message: '测试图片存储不可用' }; }
          else data = { id: 'qa-upload', resourceCenter: { saved: true, itemId: 'qa-resource' } };
        } else if (path.endsWith('/resource-center')) data = { resourceCenter: { saved: true, itemId: 'qa-resource' } };
        else if (path === '/api/v1/assets/upload-url') data = { url: origin + '/api/v1/qa-storage', provider: 's3', bucket: 'qa', objectKey: 'qa.mp4' };
        else if (path === '/api/v1/qa-storage') return route.fulfill({ status: 200, body: '' });
        else if (path === '/api/v1/assets') data = { id: 'qa-upload-video', resourceCenter: { saved: true, itemId: 'qa-resource-video' } };
        else if (path === '/api/v1/video-materials' && request.method() === 'POST') {
          assert.equal(request.postDataJSON().productId, undefined); data = { id: 'qa-video-material' };
        }
        await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ data: error ? null : data, error }) });
      });
      await page.goto(origin + '/resource-center');
      await page.getByRole('button', { name: '查看 护肤产品主图', exact: true }).waitFor();
      await page.waitForFunction(() => [...document.querySelectorAll('.rc-cover img')].every(img => img.complete && img.naturalWidth > 0));
      assert.equal(await page.locator('video').count(), 0);
      assert.equal(await page.locator('.toast').count(), 0);
      assert.deepEqual(mutations, []);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.screenshot({ path: fileURLToPath(new URL('gallery-' + width + '.png', output)), fullPage: true });
      await page.getByRole('button', { name: '查看 护肤产品主图', exact: true }).click();
      await page.getByRole('dialog').waitFor();
      assert.equal(await page.getByRole('link',{name:'返回选品快照'}).getAttribute('href'),'/product-selection?snapshot=qa-snapshot');
      await page.waitForFunction(() => document.querySelector('.rc-preview img')?.naturalWidth > 0);
      await page.screenshot({ path: fileURLToPath(new URL('preview-' + width + '.png', output)), fullPage: true });
      await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('dialog').count(), 0);
      await page.getByRole('button', { name: '加载更多', exact: true }).click();
      await page.getByText('补充商品图', { exact: true }).waitFor();
      assert.equal(await page.getByText('护肤产品主图', { exact: true }).count(), 1);
      await page.getByLabel('来源筛选').selectOption('snapshot');
      await page.getByLabel('快照筛选').selectOption('qa-snapshot');
      await page.waitForTimeout(150);assert.equal(queries.at(-1).snapshotId,'qa-snapshot');
      await page.getByLabel('来源筛选').selectOption('');
      await page.getByRole('tab', { name: /视频素材/ }).click();
      await page.getByText('产品展示短视频', { exact: true }).waitFor();
      assert.equal(queries.at(-1).cursor, undefined);
      await page.getByRole('button',{name:'喜欢 产品展示短视频',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('[aria-label="喜欢 产品展示短视频"]')?.getAttribute('aria-pressed')==='true');
      await page.locator('.toast').waitFor();
      await page.getByRole('button',{name:'收藏 产品展示短视频',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('[aria-label="收藏 产品展示短视频"]')?.getAttribute('aria-pressed')==='true');
      await page.getByRole('button',{name:'喜欢 产品展示短视频',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('[aria-label="喜欢 产品展示短视频"]')?.getAttribute('aria-pressed')==='false');
      assert.equal(await page.getByRole('button',{name:'收藏 产品展示短视频',exact:true}).getAttribute('aria-pressed'),'true');
      assert.equal(await page.getByText('产品展示短视频',{exact:true}).count(),1);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:fileURLToPath(new URL('video-marks-'+width+'.png',output)),fullPage:true});
      await page.getByRole('button',{name:'收藏 产品展示短视频',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('[aria-label="收藏 产品展示短视频"]')?.getAttribute('aria-pressed')==='false');
      await page.locator('.toast').waitFor({state:'detached',timeout:4500});
      assert.equal(await page.locator('video').count(), 0);
      await page.getByRole('button', { name: '查看 产品展示短视频', exact: true }).click();
      await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1 && v.videoWidth > 0; });
      await page.getByRole('button', { name: '关闭', exact: true }).click();
      assert.equal(await page.locator('video').count(), 0);
      await page.getByLabel('来源筛选').selectOption('favorite');
      await page.getByText('已收藏的外链视频', { exact: true }).waitFor();
      await page.getByRole('button', { name: '查看 已收藏的外链视频', exact: true }).click();
      assert.equal(await page.locator('video').count(), 0);
      assert.equal(await page.getByRole('dialog').getByRole('button', { name: '下载', exact: true }).count(), 0);
      await page.keyboard.press('Escape');
      await page.getByLabel('来源筛选').selectOption('');
      await page.getByRole('tab', { name: /AI视频/ }).click();
      await page.getByText('护肤产品裂变成片', { exact: true }).waitFor();
      await page.getByRole('tab', { name: /图片/ }).click();
      await page.getByLabel('搜索资源').fill('不存在'); await page.getByRole('button', { name: '搜索', exact: true }).click();
      await page.getByText('暂无图片', { exact: true }).waitFor(); await page.getByRole('button', { name: '清除筛选', exact: true }).click();
      await page.getByRole('button', { name: '查看 护肤产品主图', exact: true }).waitFor();
      await page.goto(origin+'/product-selection?snapshot=qa-snapshot');
      await page.getByText('快照保存时商品名称',{exact:true}).waitFor();
      assert.equal(await page.locator('.toast').count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.getByRole('region',{name:'快照详情'}).getByRole('button',{name:'进入素材推荐',exact:true}).scrollIntoViewIfNeeded();
      await page.getByRole('region',{name:'快照详情'}).screenshot({path:fileURLToPath(new URL('snapshot-'+width+'.png',output))});
      await page.goto(origin+'/resource-center');
      await page.getByRole('button',{name:'查看 护肤产品主图',exact:true}).waitFor();
      const downloadEvent = page.waitForEvent('download');
      await page.getByRole('button', { name: '下载 护肤产品主图', exact: true }).click();
      const download = await downloadEvent; assert.match(download.suggestedFilename(), /护肤产品主图/);
      await page.getByRole('button', { name: '上传图片', exact: true }).first().click();
      await page.getByLabel('图片文件').setInputFiles({ name: '测试商品图.jpg', mimeType: 'image/jpeg', buffer: covers[0] });
      await page.getByRole('button', { name: '上传', exact: true }).click();
      await page.getByRole('dialog').waitFor({ state: 'detached' }); await page.locator('.toast').waitFor();
      await page.waitForTimeout(3000); assert.equal(await page.locator('.toast').isVisible(), true);
      await page.locator('.toast').waitFor({ state: 'detached', timeout: 1200 });
      failUpload = true;
      await page.getByRole('button', { name: '上传图片', exact: true }).first().click();
      await page.getByLabel('图片文件').setInputFiles({ name: 'test.jpg', mimeType: 'image/jpeg', buffer: covers[0] });
      await page.getByRole('button', { name: '上传', exact: true }).click();
      await page.getByText('测试图片存储不可用', { exact: true }).waitFor();
      assert.equal(await page.locator('.toast').count(), 0);
      await page.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('button', { name: '上传视频', exact: true }).click();
      await page.getByLabel('视频文件').setInputFiles({ name: 'video.mp4', mimeType: 'video/mp4', buffer: Buffer.from('qa video payload') });
      await page.getByRole('button', { name: '上传', exact: true }).click();
      await page.getByRole('dialog').waitFor({ state: 'detached' });
      await page.locator('.toast').waitFor(); await page.locator('.toast').waitFor({ state: 'detached', timeout: 4500 });
      failList = true; await page.getByRole('button', { name: '刷新资源', exact: true }).click();
      await page.getByText('资源加载失败，请稍后重试。', { exact: true }).waitFor({ timeout: 15000 });
      failList = false; await page.getByRole('button', { name: '重试', exact: true }).click();
      await page.getByRole('button', { name: '查看 护肤产品主图', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.deepEqual(errors, []);
      assert.equal(mutations.every(path => path.startsWith('/api/v1/video-likes/') || path.startsWith('/api/v1/video-favorites/') || ['/api/v1/assets/images', '/api/v1/assets/qa-upload/resource-center', '/api/v1/assets/upload-url', '/api/v1/qa-storage', '/api/v1/assets', '/api/v1/video-materials'].includes(path)), true);
      console.log('PASS ' + width + ': covers, gallery, cursor reset, preview, download, upload, dual marks, snapshot filter and return, 3500ms toast, errors, no overflow or paid mutations');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
