import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const origin = process.env.RECREATION_UI_URL ?? 'http://127.0.0.1:5173';
const layoutOnly = process.env.RECREATION_PREP_LAYOUT_ONLY === '1';
const output = process.env.RECREATION_REPORT_DIR
  ? new URL('browser-preparation/', pathToFileURL(process.env.RECREATION_REPORT_DIR + '/'))
  : new URL('../artifacts/recreation-preparation/', import.meta.url);
await mkdir(output, { recursive: true });
const fixtureRoot = process.env.RECREATION_FIXTURE_DIR;
const image = await readFile(fixtureRoot ? fixtureRoot + '/fixture.png' : new URL('../artifacts/fission-pipeline-fixture.png', import.meta.url));
const video = await readFile(fixtureRoot ? fixtureRoot + '/fixture.mp4' : new URL('../artifacts/fission-pipeline-fixture.mp4', import.meta.url));
const sessionId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const videoId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const batchId = 'cccccccc-cccc-4ccc-bccc-cccccccccccc';
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390, 360]) {
    const context = await browser.newContext({ viewport: { width, height: width === 1440 ? 1000 : 844 } });
    try {
      const page = await context.newPage();
      const errors = [], paidRequests = [], calls = [];
      let creates = 0;
      const brief = { name: '白色水杯', facts: ['容量500ml'], appearance: '白色杯身', prohibitedClaims: '', imageAssetIds: [], sourceVideoIds: [], revision: 'brief-1' };
      const material = { id: videoId, workspaceId: 'qa-workspace', productId: null, assetId: videoId, title: '日常水杯开箱与细节展示参考素材', creatorName: '测试素材', platform: '本地上传', views: 0, conversionRate: 0, durationSeconds: 3, ingestState: 'workspace_ready', previewUrl: origin + '/api/fixture.mp4', coverUrl: origin + '/api/fixture.png', metadata: { mediaValidated: true, downloadStatus: 'downloaded' } };
      const plan = { title: '通勤桌边的新搭档', creativeConcept: '用晨间办公场景呈现主体与容量', adaptationNotes: 'SECRET_ADAPTATION', shots: [{ durationSeconds: 5, visual: '白色水杯放在办公桌边，镜头推进杯身细节', voiceover: '桌边放一只五百毫升的水杯，工作时喝水更顺手。', subtitle: '500ml 日常容量', analysis: 'SECRET_ANALYSIS', videoPrompt: 'SECRET_PROMPT' }] };
      const item = { id: 'item-1', sourceVideoId: videoId, productId: null, position: 0, count: 2, revision: 1, draft: { storyboard: true, storyboardOutput: { variants: [plan, { ...plan, title: '晨间补水的新场景' }] }, renderMode: 'ai-original', frameIndex: 0, analysisByFrame: {} }, state: 'storyboard-confirmation', completed: 0, readiness: '', storyboardToken: 'token', storyboardConfirmed: false, source: { title: material.title, available: true }, tasks: [] };
      const batch = { id: batchId, recreationSessionId: sessionId, paused: false, stopped: false, status: 'waiting', planned: 2, completed: 0, items: [item] };
      item.adaptationSummary = { version: 1, status: 'needs-review',
        methods: [
          { key: 'hookPattern', label: '开头结构', available: true }, { key: 'pacing', label: '叙事节奏', available: true },
          { key: 'demonstration', label: '展示方法', available: true }, { key: 'conversion', label: '行动引导', available: true },
        ],
        replacements: [
          { label: '主体', description: '以本次保存的主体资料与参考图约束新画面，不沿用原片人物身份。' },
          { label: '事实', description: '新主张只允许引用主体已确认事实；原片卖点不作为本次事实依据。' },
          { label: '口播与场景', description: '借鉴抽象表达方法，重新编写口播与场景；实际内容以各版新分镜为准。' },
        ],
        coverage: { mode: 'partial-audio', omittedSegments: 3, description: '已结合抽样画面与其余可靠口播；存疑口播已排除，不补写缺失内容。' },
      };
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const request = route.request(), pathname = new URL(request.url()).pathname, method = request.method();
        calls.push({ pathname, method });
        if (pathname === '/api/fixture.png' || pathname.endsWith('/content') || pathname.endsWith('/cover')) {
          await route.fulfill({ contentType: 'image/png', body: image }); return;
        }
        if (pathname === '/api/fixture.mp4') { await route.fulfill({ contentType: 'video/mp4', body: video }); return; }
        if (pathname === '/api/fixture-upload' && method === 'PUT') { await route.fulfill({ status: 200, body: '' }); return; }
        if (method !== 'GET' && (/\/(plan|commit)$/.test(pathname) || pathname.includes('/generation-tasks') || pathname.includes('/billing/quotes'))) paidRequests.push({ pathname, method });
        let data = { items: [], total: 0 };
        if (pathname === '/api/auth/me') data = { id: 'qa-user', workspaceId: 'qa-workspace', role: 'brand_operator', email: 'qa@example.invalid', displayName: '测试运营' };
        else if (pathname === '/api/health') data = { status: 'healthy', database: 'connected' };
        else if (pathname === '/api/v1/settings/public') data = { general: { platformName: '龙道智能带货', timezone: 'Asia/Shanghai', currency: 'CNY' } };
        else if (pathname === '/api/v1/workspaces') data = [{ id: 'qa-workspace', name: '测试工作区' }];
        else if (pathname === '/api/v1/recreation-sessions' && method === 'POST') { creates++; data = { id: sessionId, ...brief }; }
        else if (pathname === '/api/v1/recreation-sessions/' + sessionId) data = brief;
        else if (pathname === '/api/v1/recreation-sessions/' + sessionId + '/images') { Object.assign(brief, request.postDataJSON()); data = brief; }
        else if (pathname === '/api/v1/assets/images') data = { id: 'image-1', resourceCenter: { saved: true, itemId: 'resource-image-1' } };
        else if (pathname === '/api/v1/assets/upload-url') data = { url: origin + '/api/fixture-upload', provider: 'local', bucket: 'qa', objectKey: 'qa/video.mp4' };
        else if (pathname === '/api/v1/assets' && method === 'POST') data = { id: videoId };
        else if (pathname === '/api/v1/video-materials' && method === 'POST') { brief.sourceVideoIds = [videoId]; data = material; }
        else if (pathname === '/api/v1/video-materials/' + videoId) data = material;
        else if (pathname.endsWith('/video-config')) data = { configId: 'platform:video_generation', model: 'fixture-model', size: '720x1280', durationSeconds: 5, allowedDurations: [5], canEdit: false, connections: [] };
        else if (pathname === '/api/v1/fission-batches' || pathname === '/api/v1/fission-batches/' + batchId) data = batch;
        else if (pathname.endsWith('/items/item-1') && method === 'PATCH') { const body = request.postDataJSON(); item.draft = { ...item.draft, ...body.draft }; item.revision++; item.storyboardConfirmed = false; data = batch; }
        else if (pathname.includes('/generation-tasks/')) data = [];
        else if (pathname === '/api/v1/video-downloads/active') data = null;
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data, error: null }) });
      });
      await page.goto(origin + (layoutOnly ? '/recreation/sessions/' + sessionId : '/recreation'));
      await page.waitForURL('**/recreation/sessions/' + sessionId);
      const imageInput = page.getByLabel('上传复刻参考图', { exact: true });
      await imageInput.waitFor({state:'attached'});
      await page.waitForFunction(() => !document.querySelector('input[aria-label="上传复刻参考图"]')?.disabled);
      const cards=page.locator('.recreation-prep-action');
      assert.equal(await cards.count(),2);
      const cardLayout=await cards.evaluateAll(elements=>elements.map(element=>{
        const rect=element.getBoundingClientRect(),style=getComputedStyle(element);
        return{x:rect.x,y:rect.y,width:rect.width,height:rect.height,background:style.backgroundColor,border:style.borderTopWidth,radius:style.borderRadius};
      }));
      assert.ok(cardLayout.every(card=>card.background==='rgb(255, 255, 255)'&&card.border==='1px'&&card.radius==='8px'));
      if(width===1440){assert.ok(Math.abs(cardLayout[0].y-cardLayout[1].y)<2);assert.ok(cardLayout[1].x>cardLayout[0].x+cardLayout[0].width);}
      else assert.ok(cardLayout[1].y>=cardLayout[0].y+cardLayout[0].height);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:fileURLToPath(new URL('empty-'+width+'.png',output)),fullPage:true});
      assert.equal(await page.getByRole('button', { name: '继续创作', exact: true }).isDisabled(), true);
      await imageInput.setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: image });
      await page.getByAltText('复刻参考图 1', { exact: true }).waitFor();
      await page.getByLabel('上传爆款参考视频', { exact: true }).setInputFiles({ name: 'reference.mp4', mimeType: 'video/mp4', buffer: video });
      const upload = page.getByRole('button', { name: '上传并保存视频', exact: true });
      assert.equal(await upload.isDisabled(), true);
      await page.getByLabel('我确认拥有该视频的使用权').check();
      await upload.click();
      await page.getByText('参考视频已入库。准备完成后可继续创作。', { exact: true }).waitFor();
      assert.ok(page.url().endsWith('/recreation/sessions/' + sessionId));
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === '继续创作' && !button.disabled));
      assert.equal(calls.some(call => call.pathname.includes('/fission-batches')), false);
      await page.reload();
      await page.getByRole('heading', { name: '素材已就绪', exact: true }).waitFor();
      assert.equal(creates, layoutOnly ? 0 : 1);
      await page.getByRole('button', { name: '从素材库选择', exact: true }).click();
      await page.getByRole('button', { name: '打开素材库', exact: true }).waitFor();
      assert.ok(page.url().endsWith('/recreation/sessions/' + sessionId));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      const assetsReady = await page.getByAltText('复刻参考图 1', { exact: true }).evaluate(img => img.complete && img.naturalWidth > 0);
      assert.equal(assetsReady, true);
      await page.screenshot({ path: fileURLToPath(new URL('ready-' + width + '.png', output)), fullPage: true });
      await page.getByRole('button', { name: '继续创作', exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: fileURLToPath(new URL('ready-actions-' + width + '.png', output)), fullPage: true });
      if(layoutOnly){
        assert.deepEqual(paidRequests,[]);assert.deepEqual(errors,[]);
        console.log('PASS recreation material cards '+width+': empty/ready states, responsive geometry, upload and rights flow, no overflow or paid requests');
        continue;
      }
      await page.getByRole('button', { name: '继续创作', exact: true }).click();
      await page.waitForURL('**/recreation/content-fission/batches/' + batchId);
      assert.equal(await page.locator('.flow-bar .flow-step.active').textContent(), '3裂变生成');
      assert.equal(await page.locator('.flow-bar').innerText().then(text => text.includes('选品')), false);
      await page.getByRole('region', { name: '完整新口播', exact: true }).waitFor();
      assert.equal(await page.getByText(/SECRET_(ADAPTATION|ANALYSIS|PROMPT)/).count(), 0);
      const adaptation = page.locator('details.creative-adaptation');
      assert.equal(await adaptation.getAttribute('open'), null);
      const beforeSummary = calls.length;
      await adaptation.locator('summary').click();
      await page.getByRole('region', { name: '理解覆盖', exact: true }).waitFor();
      assert.equal(await page.getByText('已排除存疑口播：3 段', { exact: true }).isVisible(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.equal(await page.getByText(/SECRET_(ADAPTATION|ANALYSIS|PROMPT)/).count(), 0);
      await page.screenshot({ path: fileURLToPath(new URL('adaptation-expanded-' + width + '.png', output)), fullPage: true });
      await adaptation.screenshot({ path: fileURLToPath(new URL('adaptation-detail-' + width + '.png', output)) });
      await page.getByRole('button', { name: '核对主体资料', exact: true }).click();
      assert.equal(await page.getByLabel('主体资料与参考图', { exact: true }).evaluate(el => el === document.activeElement), true);
      await adaptation.locator('summary').focus();
      await page.keyboard.press('Enter');
      assert.equal(await adaptation.getAttribute('open'), null);
      assert.ok(calls.slice(beforeSummary).every(call => call.method === 'GET'), 'summary interactions must not write or create tasks');
      const comparison = page.locator('details.recreation-comparison');
      assert.equal(await comparison.getAttribute('open'), null);
      const beforeComparison = calls.length;
      await comparison.locator('summary').click();
      await page.getByRole('region', { name: '版本对照内容', exact: true }).waitFor();
      assert.equal(await page.getByLabel('对照基准版本', { exact: true }).inputValue(), '0');
      assert.equal(await page.getByLabel('对照比较版本', { exact: true }).inputValue(), '1');
      assert.equal(await page.getByRole('region', { name: '完整口播对照', exact: true }).getByText('文本相同', { exact: true }).isVisible(), true);
      assert.equal(await page.getByRole('region', { name: '脚本标题对照', exact: true }).getByText('文本不同', { exact: true }).isVisible(), true);
      assert.equal(await page.getByText(/SECRET_(ADAPTATION|ANALYSIS|PROMPT)/).count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await comparison.screenshot({ path: fileURLToPath(new URL('comparison-' + width + '.png', output)) });
      await comparison.getByRole('region', { name: '字幕对照', exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: fileURLToPath(new URL('comparison-bottom-' + width + '.png', output)), fullPage: true });
      await page.getByLabel('对照基准版本', { exact: true }).selectOption('1');
      assert.equal(await page.getByLabel('对照比较版本', { exact: true }).inputValue(), '0');
      const downloading = page.waitForEvent('download');
      await page.getByRole('button', { name: '导出本次对照', exact: true }).click();
      const download = await downloading;
      assert.equal(download.suggestedFilename(), '版本对照_素材1_2与1.txt');
      const exported = await readFile(await download.path(), 'utf8');
      assert.ok(exported.includes('分镜待确认') && exported.includes('不代表语义差异或成片质量验收'));
      assert.equal(/SECRET_(ADAPTATION|ANALYSIS|PROMPT)/.test(exported), false);
      await comparison.locator('summary').focus();
      await page.keyboard.press('Enter');
      assert.equal(await comparison.getAttribute('open'), null);
      assert.ok(calls.slice(beforeComparison).every(call => call.method === 'GET'), 'comparison interactions and download must be read-only');
      await page.getByRole('tab', { name: '脚本 2', exact: true }).click();
      await page.getByRole('button', { name: '编辑脚本', exact: true }).click();
      await page.getByLabel('脚本标题', { exact: true }).fill('运营修改的第二版');
      await comparison.locator('summary').click();
      assert.equal(await comparison.getByRole('status').innerText().then(text => text.includes('脚本有未保存修改 · 对照为已有版本')), true);
      assert.equal(await page.getByLabel('第 2 版脚本标题', { exact: true }).innerText(), '晨间补水的新场景');
      await comparison.locator('summary').click();
      assert.equal(await page.getByTestId('content.storyboard.generate').isDisabled(), true);
      assert.equal(await page.getByTestId('content.storyboard.count').isDisabled(), true);
      assert.equal(await page.getByRole('button', { name: '制作视频并确认费用', exact: true }).isDisabled(), true);
      await page.getByRole('button', { name: '保存脚本修改', exact: true }).click();
      await page.waitForFunction(() => document.body.innerText.includes('已保存'));
      await page.getByText('运营修改的第二版', { exact: false }).first().waitFor();
      assert.equal(item.draft.storyboardOutput.variants[0].title, plan.title);
      await page.getByRole('tab', { name: '脚本 1', exact: true }).click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.screenshot({ path: fileURLToPath(new URL('workspace-' + width + '.png', output)), fullPage: true });
      await page.getByRole('button', { name: '制作视频并确认费用', exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: fileURLToPath(new URL('workspace-actions-' + width + '.png', output)), fullPage: true });
      await page.goto(origin + '/content-fission/batches/' + batchId);
      await page.waitForURL('**/recreation/content-fission/batches/' + batchId);
      await page.getByRole('region', { name: '完整新口播', exact: true }).waitFor();
      await page.locator('[data-testid="nav.card.recreation"][aria-current="page"]').waitFor();
      assert.equal(await page.getByLabel('版本 1 策略', { exact: true }).inputValue(), 'structure');
      await page.getByLabel('版本 2 策略', { exact: true }).selectOption('scene');
      await page.waitForFunction(() => document.body.innerText.includes('已保存'));
      assert.deepEqual(item.draft.recreationPolicy, { version: 1, variants: ['structure', 'scene'] });
      assert.equal(await page.getByRole('button', { name: '确认并保存分镜', exact: true }).isDisabled(), true);
      assert.equal(await page.getByTestId('content.storyboard.generate').isEnabled(), true);
      assert.equal(await page.getByRole('button', { name: '制作视频并确认费用', exact: true }).isDisabled(), true);
      await page.reload();
      await page.getByLabel('版本 2 策略', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('版本 2 策略', { exact: true }).inputValue(), 'scene');
      await comparison.locator('summary').click();
      assert.equal(await comparison.getByRole('status').innerText().then(text => text.includes('版本策略已变化')), true);
      assert.equal(await comparison.getByText('脚本策略：结构借鉴', { exact: true }).count(), 2);
      assert.equal(await comparison.getByText('脚本策略：场景变化', { exact: true }).count(), 0);
      await comparison.locator('summary').click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.getByLabel('逐版创作策略', { exact: true }).screenshot({ path: fileURLToPath(new URL('strategies-' + width + '.png', output)) });
      item.storyboardPolicy = structuredClone(item.draft.recreationPolicy);
      await page.reload();
      await page.getByRole('region', { name: '完整新口播', exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: '确认并保存分镜', exact: true }).isEnabled(), true);
      await page.getByRole('button', { name: '编辑脚本', exact: true }).click();
      await page.getByLabel('版本 2 策略', { exact: true }).and(page.locator(':disabled')).waitFor();
      assert.equal(await page.getByLabel('版本 2 策略', { exact: true }).isDisabled(), true);
      await page.getByRole('button', { name: '取消编辑', exact: true }).click();
      const settings = page.getByRole('region', { name: '本条素材生成设置', exact: true });
      await settings.getByLabel('视频时长', { exact: true }).selectOption('15');
      await settings.getByLabel('画面比例', { exact: true }).selectOption('1:1');
      assert.deepEqual(await settings.getByLabel('输出分辨率', { exact: true }).locator('option').evaluateAll(options => options.map(option => option.value)), ['480p', '720p', '1080p']);
      await settings.getByLabel('输出分辨率', { exact: true }).selectOption('480p');
      assert.equal(await settings.getByLabel('发布平台', { exact: true }).count(), 0);
      await settings.getByLabel('口播与字幕语言', { exact: true }).selectOption('en-US');
      assert.equal(await settings.getByLabel('中文配音', { exact: true }).isChecked(), false);
      assert.equal(await settings.getByLabel('中文配音', { exact: true }).isDisabled(), true);
      await settings.getByLabel('转场音效', { exact: true }).check();
      await settings.getByLabel('保留品牌标识', { exact: true }).check();
      assert.equal(await page.getByTestId('content.storyboard.generate').isDisabled(), true);
      await settings.getByLabel('上传品牌图片', { exact: true }).setInputFiles({ name: 'brand.png', mimeType: 'image/png', buffer: image });
      await settings.getByAltText('品牌标识', { exact: true }).waitFor();
      await page.waitForFunction(() => document.body.innerText.includes('已保存'));
      assert.equal(item.draft.recreationOptions.aspectRatio, '1:1');
      assert.equal(item.draft.recreationOptions.durationSeconds, 15);
      assert.equal(item.draft.recreationOptions.resolution, '480p');
      assert.equal(item.draft.recreationOptions.targetPlatform, 'general');
      assert.equal(item.draft.recreationOptions.language, 'en-US');
      assert.equal(item.draft.recreationOptions.soundEffects, true);
      assert.equal(item.draft.recreationOptions.preserveBrand, true);
      assert.equal(await page.getByRole('button', { name: '确认并保存分镜', exact: true }).isDisabled(), true);
      assert.equal(await page.getByRole('button', { name: '制作视频并确认费用', exact: true }).isDisabled(), true);
      await page.reload();
      await settings.getByAltText('品牌标识', { exact: true }).waitFor();
      assert.equal(await settings.getByLabel('画面比例', { exact: true }).inputValue(), '1:1');
      assert.equal(await settings.getByLabel('输出分辨率', { exact: true }).inputValue(), '480p');
      assert.equal(await settings.getByLabel('发布平台', { exact: true }).count(), 0);
      assert.equal(await settings.getByLabel('口播与字幕语言', { exact: true }).inputValue(), 'en-US');
      assert.equal(await settings.getByAltText('品牌标识', { exact: true }).evaluate(img => img.complete && img.naturalWidth > 0), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await settings.screenshot({ path: fileURLToPath(new URL('settings-' + width + '.png', output)) });
      await settings.evaluate(el => el.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: fileURLToPath(new URL('settings-page-' + width + '.png', output)), fullPage: true });
      await settings.locator('details').scrollIntoViewIfNeeded();
      await page.screenshot({ path: fileURLToPath(new URL('settings-bottom-' + width + '.png', output)), fullPage: true });
      assert.equal(calls.some(call => call.method === 'PUT' && call.pathname.endsWith('/video-config')), false);
      item.storyboardOptions = structuredClone(item.draft.recreationOptions);
      await page.reload();
      await page.getByRole('button', { name: '确认并保存分镜', exact: true }).and(page.locator(':enabled')).waitFor();
      item.tasks = [{ id: 'existing-video', stage: 'generate', variant: 1, status: 'failed', progress: 0 }];
      await page.reload();
      await page.getByRole('region', { name: '完整新口播', exact: true }).waitFor();
      assert.equal(await page.getByLabel('版本 2 策略', { exact: true }).isDisabled(), true);
      delete item.adaptationSummary;
      await page.reload();
      await page.getByRole('region', { name: '完整新口播', exact: true }).waitFor();
      assert.equal(await page.locator('details.creative-adaptation').count(), 0, 'legacy results must not expose raw evidence as a fallback');
      const longText = 'LongUnbrokenText'.repeat(20) + '完整口播长文本。'.repeat(20);
      item.draft.storyboardOutput = { variants: [plan, { ...plan, shots: [{ ...plan.shots[0], voiceover: longText, subtitle: longText }] }] };
      await page.reload();
      await comparison.locator('summary').click();
      const longVoiceover = comparison.getByLabel('第 2 版完整口播', { exact: true });
      await longVoiceover.scrollIntoViewIfNeeded();
      assert.equal(await longVoiceover.innerText(), longText);
      assert.equal(await longVoiceover.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.screenshot({ path: fileURLToPath(new URL('comparison-long-' + width + '.png', output)), fullPage: true });
      const different = { ...plan, shots: [{ durationSeconds: 4, visual: '厨房水杯的新画面', voiceover: '厨房喝水的新口播', subtitle: '厨房场景' }] };
      item.count = 4;
      item.storyboardPolicy = { version: 1, variants: ['structure', 'scene', 'opening', 'expression'] };
      item.draft.recreationPolicy = structuredClone(item.storyboardPolicy);
      item.draft.storyboardOutput = { variants: [plan, different, { ...plan, title: '第三版不同标题' }, { shots: [{}] }] };
      await page.reload();
      await comparison.locator('summary').click();
      const review = page.getByRole('region', { name: '全版本脚本核对', exact: true });
      await review.waitFor();
      assert.ok((await review.innerText()).includes('4 版 · 3 组文本相同 · 1 版待补齐'));
      assert.ok((await review.innerText()).includes('待补齐：完整口播、完整画面、字幕、镜头时长'));
      assert.equal(await review.getByText('第 1、3 版', { exact: true }).count(), 3);
      assert.equal(await review.getByText('开头变化', { exact: true }).isVisible(), true);
      assert.equal(await review.getByText('表达变化', { exact: true }).isVisible(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await review.screenshot({ path: fileURLToPath(new URL('script-review-' + width + '.png', output)) });
      const beforeReview = calls.length;
      await review.getByRole('button', { name: '对照第 1、3 版完整口播', exact: true }).focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.getByLabel('对照基准版本', { exact: true }).inputValue(), '0');
      assert.equal(await page.getByLabel('对照比较版本', { exact: true }).inputValue(), '2');
      assert.equal(await comparison.getByRole('region', { name: '完整口播对照', exact: true }).evaluate(el => el === document.activeElement), true);
      const reviewDownloading = page.waitForEvent('download');
      await review.getByRole('button', { name: '导出核对清单', exact: true }).click();
      const reviewDownload = await reviewDownloading;
      assert.equal(reviewDownload.suggestedFilename(), '脚本核对_素材1.txt');
      const checklist = await readFile(await reviewDownload.path(), 'utf8');
      assert.ok(checklist.includes('完整口播文本相同：第 1、3 版'));
      assert.ok(checklist.includes('第 4 版 · 脚本策略：表达变化'));
      assert.ok(checklist.includes('分镜待确认') && checklist.includes('不代表语义差异、事实审核或成片质量验收'));
      assert.equal(/SECRET_(ADAPTATION|ANALYSIS|PROMPT)/.test(checklist), false);
      assert.equal(checklist.includes(plan.shots[0].voiceover), false);
      assert.ok(calls.slice(beforeReview).every(call => call.method === 'GET'), 'review navigation and checklist download must be read-only');
      item.draft.storyboardOutput.variants[2] = { ...different, shots: [{ durationSeconds: 3, visual: '第三版独立画面', voiceover: '第三版独立口播', subtitle: '第三版独立字幕' }] };
      await page.reload();
      await comparison.locator('summary').click();
      await review.getByText('未发现完整字段的文本相同组', { exact: true }).waitFor();
      assert.ok((await review.innerText()).includes('4 版 · 0 组文本相同 · 1 版待补齐'));
      assert.equal(await review.getByRole('button', { name: '对照第 1、3 版完整口播', exact: true }).count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.deepEqual(paidRequests, []);
      assert.deepEqual(errors, []);
      console.log('PASS recreation preparation ' + width + ': explicit continue, refresh restore, rights, safe summary, read-only comparison, all-version review and downloads, saved policy and delivery settings, brand preview, editing guards, no paid requests or overflow');
    } catch (error) {
      const failedPage = context.pages()[0];
      if (failedPage) {
        console.error((await failedPage.locator('body').innerText()).slice(-16000));
        await failedPage.screenshot({ path: fileURLToPath(new URL('failure-' + width + '.png', output)), fullPage: true });
      }
      throw error;
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
