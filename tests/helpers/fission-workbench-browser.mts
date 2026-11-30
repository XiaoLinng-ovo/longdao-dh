import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import {randomUUID} from 'node:crypto';
import type { FastifyInstance } from 'fastify';

// Use the production entry point: no auth, router, store or request-identity stubs.
export async function prepareFissionWorkbenchBrowser(app: FastifyInstance) {
  const bundle = await build({
    entryPoints: ['apps/web/src/main.tsx'], bundle: true, write: false,
    outfile: 'workbench.js', jsx: 'automatic',
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.woff2': 'dataurl' },
    define: { 'import.meta.env': JSON.stringify({ VITE_API_BASE_URL: 'same-origin', VITE_API_MODE: 'server', DEV: false }) },
  });
  for (const extension of ['js', 'css']) {
    const file = bundle.outputFiles!.find(file => file.path.endsWith('.' + extension));
    assert.ok(file);
    app.get('/__fixture/workbench.' + extension, (_request, reply) => reply
      .type(extension === 'js' ? 'text/javascript' : 'text/css').send(Buffer.from(file.contents)));
  }
  for(const route of ['/resource-center','/video-materials','/content-fission','/creation-history','/content-fission/batches/:batchId','/model-config','/enterprise'])app.get(route, (_request, reply) => reply.type('text/html').send(
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/__fixture/workbench.css"></head><body><div id="root"></div><script src="/__fixture/workbench.js"></script></body></html>',
  ));
  return async (input: { batchId: string; sourceBatchId:string; token: string; otherToken: string; skuKey:string; drain(): Promise<void> }) => {
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({ headless: true });
    const directory = '.local/fission-authenticated-workbench';
    await mkdir(directory, { recursive: true });
    const observations: unknown[] = [];
    try {
      for (const width of [1440, 390]) {
        const context = await browser.newContext({ viewport: { width, height: 1000 } });
        try {
          await context.addCookies([{ name: 'ld_session', value: input.token, url, httpOnly: true }, { name: 'ld_csrf', value: 'workbench-fixture', url }]);
          const page = await context.newPage();
          const errors: string[] = [], forbidden: string[] = [], mutations: string[] = [];
          page.on('pageerror', error => errors.push(String(error)));
          await page.route('**/*', route => {
            const target = route.request().url();
            if (target.startsWith(url + '/') || target.startsWith('blob:') || target.startsWith('data:')) return route.continue();
            forbidden.push(target); return route.abort();
          });
          page.on('request', request => {
            if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && request.url().includes('/fission-batches/')) mutations.push(request.method() + ' ' + new URL(request.url()).pathname);
          });
          page.setDefaultTimeout(15000);
          await page.goto(url + '/content-fission/batches/' + input.batchId);
          await page.getByRole('region', { name: '任务进度' }).waitFor({ timeout: 30000 });
          if (width === 1440) {
            await page.getByRole('button', { name: '重试所选失败项', exact: true }).click();
            const dialog = page.getByRole('dialog', { name: '确认恢复失败任务' });
            await dialog.waitFor();
            const commit = page.waitForResponse(response => response.url().endsWith('/commit') && response.request().method() === 'POST');
            await dialog.getByRole('button', { name: '确认并开始' }).click();
            assert.equal((await commit).status(), 200);
            await input.drain();
            await page.reload();
          }
          const result = page.locator('.result-card video');
          await result.waitFor({ timeout: 30000 });
          await page.getByRole('region', { name: '解析与交付质量' }).waitFor();
          await page.getByText('质量通过 1 条', { exact: false }).waitFor();
          await page.getByText('制作依据', { exact: true }).click();
          await page.getByText('采样复核通过，有质量提示；非逐帧或人工核验', { exact: true }).waitFor();
          await result.evaluate(async (video: HTMLVideoElement) => { video.muted = true; await video.play(); });
          await page.waitForFunction(() => (document.querySelector('.result-card video') as HTMLVideoElement)?.currentTime > 0);
          const geometry = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, video: document.querySelector('.result-card video')!.getBoundingClientRect().toJSON() }));
          assert.equal(geometry.scroll, width, 'workbench must not overflow horizontally');
          assert.ok(geometry.video.right <= width && geometry.video.left >= 0);
          await result.scrollIntoViewIfNeeded();
          await page.screenshot({ path: directory + '/delivered-' + width + '.png', fullPage: true });
          await page.getByRole('region', { name: '解析与交付质量' }).scrollIntoViewIfNeeded();
          await page.screenshot({ path: directory + '/quality-' + width + '.png', fullPage: true });
          await page.goto(url+'/content-fission/batches/'+input.sourceBatchId);
          await page.getByText('授权目录与资料来源', {exact:true}).click();
          const sourcePanel=page.getByRole('region',{name:'授权资料来源',exact:true});
          await sourcePanel.getByRole('button',{name:'新增来源授权',exact:true}).waitFor();
          if(width===1440){
            await sourcePanel.getByRole('button',{name:'新增来源授权',exact:true}).click();
            await sourcePanel.getByLabel('来源授权凭据').fill('Browser-approved fixture catalog');
            await sourcePanel.getByLabel('授权属性',{exact:true}).fill('capacity');
            assert.equal(await sourcePanel.getByLabel('授权SKU',{exact:true}).inputValue(),input.skuKey);
            const saved=page.waitForResponse(response=>response.request().method()==='PUT'&&response.url().includes('/fact-sources/'));
            await sourcePanel.getByRole('button',{name:'保存来源授权',exact:true}).click();assert.equal((await saved).status(),200);
            await sourcePanel.getByRole('button',{name:'导入目录',exact:true}).click();
            const batch={requestKey:randomUUID(),expectedSourceRevision:1,expectedSequence:0,documentRef:'browser/catalog-1',declaredDocumentSha256:'a'.repeat(64),observedAt:new Date(Date.now()-1000).toISOString(),facts:[{factKey:'capacity',skuKey:input.skuKey,attribute:'capacity',value:'500',unit:'ml',factText:'容量500ml',validFrom:new Date(Date.now()-86400000).toISOString(),validUntil:null,dynamic:false}],revokeKeys:[]};
            await sourcePanel.getByLabel('来源同步文件').setInputFiles({name:'authorized-catalog.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(batch))});
            const imported=page.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/ingestions'));
            await sourcePanel.getByRole('button',{name:'确认同步目录',exact:true}).click();assert.equal((await imported).status(),200);
            await sourcePanel.getByText('目录同步完成',{exact:false}).waitFor();
            await sourcePanel.getByText('正在保存资料来源',{exact:true}).waitFor({state:'hidden'});
          }else{
            await sourcePanel.getByRole('cell',{name:/Browser-approved fixture catalog/}).waitFor();
            await sourcePanel.getByRole('button',{name:'编辑授权',exact:true}).click();
            await sourcePanel.getByLabel('来源授权凭据').scrollIntoViewIfNeeded();
            await page.screenshot({path:directory+'/source-editor-'+width+'.png',fullPage:true});
            const save=sourcePanel.getByRole('button',{name:'保存来源授权',exact:true}),cancel=sourcePanel.getByRole('button',{name:'取消来源编辑',exact:true});
            await save.scrollIntoViewIfNeeded();
            const saveBox=await save.boundingBox(),cancelBox=await cancel.boundingBox();assert.ok(saveBox&&cancelBox);
            for(const box of[saveBox,cancelBox])assert.ok(box.x>=0&&box.x+box.width<=width,'source editor commands must fit mobile width');
            assert.ok(saveBox.x+saveBox.width<=cancelBox.x||cancelBox.x+cancelBox.width<=saveBox.x||saveBox.y+saveBox.height<=cancelBox.y||cancelBox.y+cancelBox.height<=saveBox.y,'source editor commands must not overlap');
            await page.screenshot({path:directory+'/source-editor-actions-'+width+'.png',fullPage:false});
            await sourcePanel.getByRole('button',{name:'取消来源编辑',exact:true}).click();
          }
          await sourcePanel.scrollIntoViewIfNeeded();
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,'source management must not overflow the viewport');
          await page.screenshot({path:directory+'/sources-'+width+'.png',fullPage:true});
          await page.goto(url+'/content-fission/batches/'+input.batchId);
          await page.locator('.result-card video').waitFor();
          const mutationCount = mutations.length;
          await page.reload(); await page.locator('.result-card video').waitFor();
          assert.equal(mutations.length, mutationCount, 'reload must not resubmit production tasks');
          await context.addCookies([{ name: 'ld_session', value: input.otherToken, url, httpOnly: true }]);
          const denied = page.waitForResponse(response => response.url() === url + '/api/v1/fission-batches/' + input.batchId && response.request().method() === 'GET');
          await page.reload(); assert.equal((await denied).status(), 404);
          await page.getByRole('alert').first().waitFor();
          assert.equal(await page.locator('.result-card video').count(), 0, 'other enterprise cannot see the final output');
          assert.deepEqual(errors, []); assert.deepEqual(forbidden, []);
          observations.push({ width, geometry, mutations, pageErrors: errors, externalRequests: forbidden, crossEnterpriseDenied: true });
        } catch (error) {
          const page = context.pages()[0];
          if (page) {
            await page.screenshot({ path: directory + '/failed-' + width + '.png', fullPage: true }).catch(() => undefined);
            await writeFile(directory + '/failed-' + width + '.html', await page.content());
          }
          throw error;
        } finally { await context.close(); }
      }
      await writeFile(directory + '/report.json', JSON.stringify({ actualApplicationEntry: true, actualCookieAuthentication: true, actualApi: true, actualWorkers: true, sourceAnalysis: 'persisted fixture', models: 'local HTTP fixtures only', observations }, null, 2));
    } finally { await browser.close(); }
  };
}
