import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer as createViteServer } from 'vite';
import { test, mock } from 'node:test';
import sharp from 'sharp';
import { buildApp } from '../apps/server/src/app.js';
import { query } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('reference optimization uses enterprise-selected image models and persists isolated, idempotent image edits', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const previousRedis = process.env.REDIS_URL; delete process.env.REDIS_URL;
  const image = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#24a88a' } }).png().toBuffer();
  const app = buildApp({ downloadFissionProductImage: async () => image }); app.log.level = 'silent';
  const objects = new Map<string, Buffer>();
  mock.method(S3CompatibleStorage.prototype, 'ensureBucket', async () => 'test');
  mock.method(S3CompatibleStorage.prototype, 'readObject', async (_bucket: string, key: string) => objects.get(key)!);
  mock.method(S3CompatibleStorage.prototype, 'putObject', async (input: { objectKey: string; body: Buffer }) => { objects.set(input.objectKey, input.body); return { bucket: 'test', objectKey: input.objectKey, byteSize: input.body.length }; });
  mock.method(S3CompatibleStorage.prototype, 'deleteObject', async (_bucket: string, key: string) => objects.delete(key));
  mock.method(S3CompatibleStorage.prototype, 'openObject', async (_bucket: string, key: string) => ({ body: Readable.from(objects.get(key)!), contentLength: objects.get(key)!.length }));
  const requests: { path: string; body: string; auth?: string }[] = [];
  let invalidOutput = false, failEdit = false;
  let release: (() => void) | undefined, hold: Promise<void> | undefined;
  const upstream = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    requests.push({ path: req.url!, body, auth: req.headers.authorization });
    if (hold) await hold;
    res.setHeader('content-type', 'application/json');
    if (failEdit && req.url?.endsWith('/images/edits')) { res.statusCode = 401; res.end('{"error":"private-key-not-for-client"}'); return; }
    res.end(JSON.stringify(req.url?.endsWith('/images/edits') ? { data: [{ b64_json: invalidOutput ? Buffer.from('not image').toString('base64') : image.toString('base64') }] } : { choices: [{ message: { content: '建议移除真人并保留商品原貌。' } }] }));
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + (upstream.address() as { port: number }).port + '/v1';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => originalFetch(String(input).startsWith('https://ai.longdaoec.com') ? baseUrl.replace(/\/v1$/, '') + new URL(String(input)).pathname : input, init);
  async function user(role: string, workspace?: string) {
    const id = randomUUID(), workspaceId = workspace ?? randomUUID(), org = randomUUID();
    if (!workspace) { await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Optimization test']); await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, org, 'Optimization test']); }
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, id + '@test.invalid', 'Optimization test']);
    await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspaceId, role]);
    if (!workspace) await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')", [org, id]);
    return { id, workspaceId, token: (await createSession(id, workspaceId)).token };
  }
  type User = Awaited<ReturnType<typeof user>>;
  async function call(who: User | null, method: 'GET' | 'PUT' | 'POST', path: string, payload?: unknown, status = 200) {
    const response = await app.inject({ method, url: '/api/v1/' + path, headers: who ? { authorization: 'Bearer ' + who.token } : {}, ...(payload === undefined ? {} : { payload }) });
    assert.equal(response.statusCode, status, response.body);
    assert.ok(!response.body.includes('private-key-not-for-client'));
    return response.json();
  }
  async function asset(workspaceId: string) {
    const id = randomUUID(); objects.set(id, image);
    await query("INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1::uuid,$2,'s3','test',$1::text,'image','image/png',$3,'ready')", [id, workspaceId, image.length]);
    return id;
  }
  try {
    const ordinary = await user('brand_operator'), admin = await user('tenant_admin', ordinary.workspaceId), coworker = await user('brand_operator', ordinary.workspaceId), foreign = await user('brand_operator');
    const session = (await call(ordinary, 'POST', 'reference-image-conversations')).data;
    const path = 'reference-image-conversations/' + session.id;
    const original = await asset(ordinary.workspaceId), foreignImage = await asset(foreign.workspaceId);
    const send = (action: 'chat' | 'edit', imageAssetId?: string) => ({ action, text: '去掉真人，保留商品', requestId: randomUUID(), ...(imageAssetId ? { imageAssetId } : {}) });
    await t.test('requires authentication, scopes conversations and reports missing model configuration', async () => {
      await call(null, 'POST', 'reference-image-conversations', undefined, 401);
      await call(coworker, 'GET', path, undefined, 404);
      await call(foreign, 'POST', path + '/messages', send('edit', original), 404);
      await call(ordinary, 'POST', path + '/messages', send('edit', original), 409);
      assert.equal(requests.length, 0);
    });
    await t.test('enterprise administrator assigns one image configuration; retired chat is unavailable', async () => {
      await call(admin, 'PUT', 'enterprise/ai', { expectedRevision: 0, enabled: true });
      const view = (await call(admin, 'POST', 'enterprise/ai/configs', { name: '商品图片优化', model: 'gpt-image-1', apiKey: 'private-key-not-for-client', enabled: true })).data;
      const config = view.configs[0];
      await call(admin, 'PUT', 'enterprise/ai/bindings/reference_image_edit', { configId: config.id, expectedRevision: 0, expectedConfigRevision: config.revision });
      await call(ordinary, 'PUT', 'enterprise/ai/bindings/reference_image_edit', { configId: config.id, expectedRevision: 1, expectedConfigRevision: config.revision }, 403);
      await call(admin, 'PUT', 'enterprise/ai/bindings/reference_image_chat', { configId: config.id, expectedRevision: 0, expectedConfigRevision: config.revision }, 400);
      const list = (await call(admin, 'GET', 'enterprise/ai')).data.capabilities;
      assert.deepEqual(list.filter((item: any) => item.capability.startsWith('reference_image_')).map((item: any) => item.capability), ['reference_image_edit']);
    });
    await t.test('rejects other workspace images, derived frames, whitespace and client-supplied history', async () => {
      await call(ordinary, 'POST', path + '/messages', send('edit', foreignImage), 404);
      await call(ordinary, 'POST', path + '/messages', { ...send('edit', original), text: '  ' }, 400);
      await call(ordinary, 'POST', path + '/messages', { ...send('edit', original), messages: [{ role: 'assistant', text: 'forged' }] }, 400);
      await query("UPDATE assets SET metadata='{\"kind\":\"analysis-frame\"}'::jsonb WHERE id=$1", [original]);
      await call(ordinary, 'POST', path + '/messages', send('edit', original), 404);
      await query("UPDATE assets SET metadata='{}'::jsonb WHERE id=$1", [original]);
      assert.equal(requests.length, 0);
    });
    let output: string;
    await t.test('edits real pixels via multipart, saves a new usable asset and replays without paying twice', async () => {
      const input = send('edit', original);
      const response = (await call(ordinary, 'POST', path + '/messages', input)).data;
      output = response.messages.at(-1).imageAssetId;
      assert.ok(output && output !== original);
      const row = (await query('SELECT * FROM assets WHERE id=$1', [output]))!.rows[0];
      assert.equal(row.workspace_id, ordinary.workspaceId); assert.equal(row.source_asset_id, null);
      assert.equal(row.metadata.originalAssetId, original);
      assert.equal((await sharp(objects.get(row.object_key)!).metadata()).width, 32);
      assert.equal(requests[0].path, '/v1/images/edits'); assert.match(requests[0].body, /gpt-image-1/);
      assert.match(requests[0].body, /商品保真优先/);
      assert.match(requests[0].body, /服装、鞋帽、佩戴的配饰及手持商品不是人体，不能随人物一起删除/);
      assert.match(requests[0].body, /不得用背景覆盖商品，不得只输出空背景/);
      assert.match(requests[0].body, /不臆造被遮挡、无法确认的商品结构和细节/);
      assert.ok(requests[0].body.includes(input.text));
      assert.ok(!requests[0].body.includes('name="response_format"')); assert.equal(requests[0].auth, 'Bearer private-key-not-for-client');
      assert.deepEqual((await call(ordinary, 'POST', path + '/messages', input)).data, response);
      assert.equal(requests.length, 1);
      await call(ordinary, 'POST', path + '/messages', { ...input, text: 'changed' }, 409);
      assert.equal((await call(ordinary, 'GET', path)).data.messages.length, 2);
    });
    await t.test('rejects retired chat and supports iterative edits from a chosen result', async () => {
      const before = requests.length;
      await call(ordinary, 'POST', path + '/messages', send('chat'), 400);
      const fresh = (await call(ordinary, 'POST', 'reference-image-conversations')).data;
      await call(ordinary, 'POST', 'reference-image-conversations/' + fresh.id + '/messages', send('edit'), 400);
      assert.equal(requests.length, before);
      const response = (await call(ordinary, 'POST', path + '/messages', { ...send('edit', output), text: '还有手部残留，再清除一下' })).data;
      const next = response.messages.at(-1).imageAssetId;
      assert.ok(next && next !== output && next !== original);
      assert.equal(response.messages.length, 4);
      assert.equal(response.messages[2].imageAssetId, output);
      assert.equal((await query('SELECT metadata FROM assets WHERE id=$1', [next]))!.rows[0].metadata.originalAssetId, output);
      assert.match(requests.at(-1)!.body, /还有手部残留，再清除一下/);
      assert.match(requests.at(-1)!.body, /去掉真人，保留商品/);
      assert.equal(requests.at(-1)!.path, '/v1/images/edits');
      assert.deepEqual((await call(ordinary, 'GET', path)).data, response);
    });
    await t.test('does not retry bad image outputs or expose provider errors and keeps originals unchanged', async () => {
      invalidOutput = true;
      const input = send('edit', original), before = requests.length;
      await call(ordinary, 'POST', path + '/messages', input, 502);
      await call(ordinary, 'POST', path + '/messages', input, 409);
      assert.equal(requests.length, before + 1);
      assert.equal((await query('SELECT count(*) FROM assets WHERE workspace_id=$1', [ordinary.workspaceId]))!.rows[0].count, '3');
      invalidOutput = false; failEdit = true;
      await call(ordinary, 'POST', path + '/messages', send('edit', original), 502);
      failEdit = false;
    });
    await t.test('serializes concurrent sends and rejects duplicate in-flight calls', async () => {
      hold = new Promise<void>(resolve => { release = resolve; });
      const before = requests.length, input = send('edit', original);
      const pending = call(ordinary, 'POST', path + '/messages', input);
      for (let i = 0; requests.length === before && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10));
      await call(ordinary, 'POST', path + '/messages', input, 409);
      await call(ordinary, 'POST', path + '/messages', send('edit', original), 409);
      release!(); hold = undefined; await pending;
      assert.equal(requests.length, before + 1);
    });
    await t.test('optimizes a product main image directly and saves only after explicit confirmation', async () => {
      const product = randomUUID(), imageUrl = 'https://p26-item.ecombdimg.com/optimization-fixture.png';
      await query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)', [product, ordinary.workspaceId, 'Main image fixture', JSON.stringify({ imageUrl })]);
      const briefPath = 'fission-pipeline/products/' + product;
      const brief = (await call(ordinary, 'GET', briefPath)).data;
      const prepared = (await call(ordinary, 'POST', briefPath + '/main-image/reference', { expectedVersion: brief.mainImageVersion })).data;
      await call(foreign, 'POST', briefPath + '/main-image/reference', { expectedVersion: brief.mainImageVersion }, 404);
      const fresh = (await call(ordinary, 'POST', 'reference-image-conversations')).data;
      const result = (await call(ordinary, 'POST', 'reference-image-conversations/' + fresh.id + '/messages', send('edit', prepared.assetId))).data;
      const edited = result.messages.at(-1).imageAssetId;
      assert.equal(result.messages[0].imageAssetId, prepared.assetId);
      assert.deepEqual((await call(ordinary, 'GET', briefPath)).data.imageAssetIds, []);
      const video=randomUUID();
      await query("INSERT INTO video_materials(id,workspace_id,product_id,title,review_status,metadata) VALUES($1,$2,$3,'Reference','pending',$4::jsonb)",[video,ordinary.workspaceId,product,JSON.stringify({downloadStatus:'link_only',sourceUrl:'https://example.invalid/reference.mp4'})]);
      const batch=(await call(ordinary,'POST','fission-batches',{sourceIds:[video],requestKey:randomUUID()})).data;
      const taskBrief='fission-batches/'+batch.id+'/items/'+batch.items[0].id+'/product-brief';
      await call(ordinary, 'PUT', taskBrief, { name: 'Main image fixture', facts: ['真实商品'], appearance: '保留商品原样', prohibitedClaims: '', imageAssetIds: [edited],expectedRevision:null });
      assert.deepEqual((await call(ordinary, 'GET', taskBrief)).data.imageAssetIds, [edited]);
      await call(coworker,'GET',taskBrief,undefined,404);
      await call(coworker,'PUT',taskBrief,{name:'forged',expectedRevision:null},404);
      assert.deepEqual((await call(ordinary,'GET',briefPath)).data.imageAssetIds,[]);
      const next=(await call(ordinary,'POST','fission-batches',{sourceIds:[video],requestKey:randomUUID()})).data;
      assert.deepEqual(next.items[0].draft.productBrief.imageAssetIds,[],'same selection starts a fresh task');
      const stored = (await query('SELECT metadata FROM products WHERE id=$1', [product]))!.rows[0].metadata;
      assert.equal(stored.imageUrl, imageUrl);
      assert.equal(stored.mainImageCache.assetId, prepared.assetId);
    });
    await t.test('browser automatically carries main image, edits and applies on desktop and mobile', { skip: process.env.REFERENCE_IMAGE_BROWSER_TEST !== '1' }, async () => {
      const browser = await chromium.launch({ headless: true });
      await app.listen({ port: 0, host: '127.0.0.1' });
      const api = 'http://127.0.0.1:' + (app.server.address() as { port: number }).port;
      const dev=await createViteServer({root:fileURLToPath(new URL('../apps/web/',import.meta.url)),define:{'import.meta.env.VITE_API_BASE_URL':'"same-origin"','import.meta.env.VITE_API_MODE':'"server"'},server:{port:0,host:'127.0.0.1',open:false}});
      await dev.listen();
      const vite = 'http://127.0.0.1:'+(dev.httpServer!.address() as {port:number}).port;
      const artifacts = fileURLToPath(new URL('../artifacts/', import.meta.url)); await mkdir(artifacts, { recursive: true });
      try {
        for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }, { width: 360, height: 800 }]) {
          const product = randomUUID();
          await query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)', [product, ordinary.workspaceId, '参考图验证商品', JSON.stringify({ imageUrl: 'https://p26-item.ecombdimg.com/fixture.png' })]);
          const video=randomUUID();
          await query("INSERT INTO video_materials(id,workspace_id,product_id,title,review_status,metadata) VALUES($1,$2,$3,'Browser reference','pending',$4::jsonb)",[video,ordinary.workspaceId,product,JSON.stringify({downloadStatus:'link_only',sourceUrl:'https://example.invalid/reference.mp4'})]);
          const batch=(await call(ordinary,'POST','fission-batches',{sourceIds:[video],requestKey:randomUUID()})).data;
          const taskBrief='fission-batches/'+batch.id+'/items/'+batch.items[0].id+'/product-brief';
          const context = await browser.newContext({ viewport });
          await context.addCookies([{ name: 'ld_session', value: ordinary.token, url: vite, httpOnly: true, sameSite: 'Lax' }]);
          const page = await context.newPage(); const errors: string[] = [];
          page.on('pageerror', error => errors.push(error.message));
          await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.pathname.startsWith('/api/')) { const response = await route.fetch({ url: api + url.pathname + url.search }); await route.fulfill({ response }); return; }
            if (url.pathname === '/__reference-image-verification') {
              const fixture = fileURLToPath(new URL('./fixtures/product-image-upload-preview.tsx', import.meta.url)).replaceAll('\\', '/');
              await route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh";RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script><script type="module" src="/@fs/' + fixture + '"></script></html>' }); return;
            }
            await route.continue();
          });
          await page.goto(vite + '/__reference-image-verification?'+new URLSearchParams({productId:product,briefPath:taskBrief,userId:ordinary.id,workspaceId:ordinary.workspaceId}));
          await page.getByRole('button', { name: '去优化' }).waitFor();
          await page.getByRole('button', { name: '去优化' }).click();
          const dialog = page.getByRole('dialog', { name: '图片优化', exact: true });
          await dialog.getByAltText('待优化图片', { exact: true }).waitFor();
          await dialog.getByRole('option', { name: '商品主图 1' }).waitFor({ state: 'attached' });
          assert.equal(await dialog.getByRole('button', { name: '对话', exact: true }).count(), 0);
          await dialog.getByLabel('修改要求').fill('去掉所有真人，保持商品颜色和形状。');
          await dialog.getByRole('button', { name: '开始优化' }).click();
          const output = dialog.getByAltText('优化后的图片', { exact: true }); await output.waitFor();
          await dialog.getByAltText('优化前的图片', { exact: true }).waitFor();
          await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLImageElement>('dialog[open] img')).some(img => img.alt === '优化后的图片' && img.naturalWidth === 32));
          const bounds = await dialog.boundingBox(); assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width && bounds.y >= 0 && bounds.y + bounds.height <= viewport.height);
          const overflow = await dialog.evaluate(element => element.scrollWidth > element.clientWidth); assert.equal(overflow, false);
          const firstVersion = await dialog.getByLabel('本次处理图片').inputValue();
          await dialog.getByRole('button', { name: '继续优化', exact: true }).click();
          await dialog.getByLabel('修改要求').fill('还有手部残留，再清除一下，保持商品不变。');
          await dialog.getByRole('button', { name: '开始优化' }).click();
          await output.nth(1).waitFor();
          const secondVersion = await dialog.getByLabel('本次处理图片').inputValue();
          assert.notEqual(secondVersion, firstVersion);
          await dialog.getByLabel('本次处理图片').selectOption(firstVersion);
          assert.equal(await dialog.getByLabel('本次处理图片').inputValue(), firstVersion);
          assert.deepEqual((await call(ordinary, 'GET', 'fission-pipeline/products/' + product)).data.imageAssetIds, []);
          await page.screenshot({ path: artifacts + '/reference-image-optimizer-' + viewport.width + '.png', fullPage: true });
          await dialog.getByRole('button', { name: '用作参考图', exact: true }).first().click();
          await dialog.getByText('已用作参考图', { exact: true }).waitFor();
          assert.deepEqual((await call(ordinary, 'GET', 'fission-pipeline/products/' + product)).data.imageAssetIds, []);
          await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
          assert.equal(await page.getByRole('button', { name: '去优化' }).evaluate(element => element === document.activeElement), true);
          await page.getByAltText('真实商品图片 1', { exact: true }).waitFor();
          await page.getByLabel('商品外观约束').fill('保留商品颜色和形状');
          await page.getByLabel('已确认的商品事实').fill('参考图中的商品');
          await page.getByRole('button', { name: '确认并保存商品资料' }).click();
          await page.getByRole('button', { name: '重新确认商品资料', exact: true }).waitFor();
          assert.deepEqual((await call(ordinary, 'GET', taskBrief)).data.imageAssetIds, [firstVersion]);
          assert.deepEqual((await call(ordinary,'GET','fission-pipeline/products/'+product)).data.imageAssetIds,[]);
          const metadata = (await query('SELECT metadata FROM products WHERE id=$1', [product]))!.rows[0].metadata;
          assert.equal(metadata.imageUrl, 'https://p26-item.ecombdimg.com/fixture.png');
          assert.equal(errors.length, 0, errors.join('\n'));
          console.log(JSON.stringify({ viewport: viewport.width, imageRendered: true, continuedEdit: true, selectedOlderVersion: true, appliedAndSaved: true, consoleErrors: errors.length }));
          await page.unrouteAll({ behavior: 'wait' });
          await context.close();
        }
      } finally { await browser.close(); await dev.close(); }
    });
  } finally {
    globalThis.fetch = originalFetch;
    release?.(); upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve()));
    await app.close(); mock.restoreAll(); await dispose();
    if (previousRedis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = previousRedis;
  }
});
