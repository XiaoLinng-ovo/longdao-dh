import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import Fastify from 'fastify';
import { BuyinBrowserLogins, registerBuyinBrowserLoginRoutes, startDriver } from '../apps/server/src/modules/buyin-browser-login.ts';

let origin = '';
let value = 0;
let loginOpened = false;
let accountConfirmed = false;
const navigation: string[] = [];
const inputs: string[] = [];
const failures: string[] = [];
const previousOrigin = process.env.LOCAL_INPUT_ORIGIN;
const previousDelay = process.env.LOCAL_INPUT_PROBE_DELAY;
const manager = new BuyinBrowserLogins((emit, exit) =>
  startDriver(emit, exit, 'buyin', resolve('tests/fixtures/remote-browser-input.py')), Date.now, 'douyin');
const validatedApi = Fastify();
// Substitute only fixture identity; keep production route validation and driver execution.
validatedApi.addHook('preHandler', async (request, reply) => {
  const body = request.body as any;
  const data = request.url.endsWith('/command')
    ? (inputs.push(body.phase ?? body.type), await manager.command('local', 'tester', body.id, body))
    : request.method === 'POST' ? await manager.start('local', 'tester') : await manager.get('local', 'tester');
  return reply.send({ data, error: null });
});
validatedApi.setErrorHandler((error: any, _request, reply) => {
  failures.push(error.code ?? error.message);
  reply.code(error.statusCode ?? 500).send({ data: null, error: { code: error.code, message: error.message } });
});
await registerBuyinBrowserLoginRoutes(validatedApi, manager, '/api/v1/video-browser-login');

const fixture = createServer(async (request, response) => {
  response.setHeader('access-control-allow-origin', 'http://127.0.0.1:5173');
  response.setHeader('access-control-allow-credentials', 'true');
  response.setHeader('access-control-allow-headers', 'content-type');
  if (request.method === 'OPTIONS') { response.writeHead(204).end(); return; }
  if (request.url === '/range') {
    response.setHeader('content-type', 'text/html');
    response.end(`<html><body><input type="range" min="0" max="100" value="0"
      style="position:absolute;left:100px;top:100px;width:400px">
      <output>0</output><button style="position:absolute;left:600px;top:200px;width:200px;height:50px"
      onclick="location.href='/login-home'">Continue local login test</button><script>document.querySelector('input').oninput=e=>{
        document.querySelector('output').textContent=e.target.value;
        fetch('/value?value='+e.target.value);
      };</script></body></html>`);
    return;
  }
  if (request.url === '/login-home') {
    navigation.push('redirect');
    response.writeHead(302, { location: '/transition' }).end(); return;
  }
  if (request.url === '/transition') {
    navigation.push('transition');
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(`<body>Loading<script>setTimeout(()=>location.replace('/login-destination'),200)</script></body>`); return;
  }
  if (request.url === '/login-destination') {
    navigation.push('home');
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(`<body><button onclick="location.href='/sign-in'">登录</button></body>`); return;
  }
  if (request.url === '/sign-in') {
    loginOpened = true;
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(`<body><h1>扫码登录</h1><button style="position:absolute;left:100px;top:200px;width:200px;height:50px"
      onclick="location.href='/confirm-local-account'">Confirm local test account</button></body>`); return;
  }
  if (request.url === '/confirm-local-account') {
    accountConfirmed = true;
    response.writeHead(302, { 'set-cookie': 'sessionid=fixture-only; Path=/; HttpOnly; SameSite=Lax', location: '/account' }).end(); return;
  }
  if (request.url === '/account') {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end('<body>Local test account connected</body>'); return;
  }
  if (request.url?.startsWith('/value?')) {
    value = Number(new URL(request.url, origin).searchParams.get('value'));
    response.end('ok'); return;
  }
  response.setHeader('content-type', 'application/json');
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const result = await validatedApi.inject({ method: request.method as 'GET' | 'POST', url: request.url!,
      ...(request.method === 'POST' ? { payload: body } : {}) });
    response.writeHead(result.statusCode).end(result.body);
  } catch (error: any) {
    failures.push(error.code ?? error.message);
    response.writeHead(error.statusCode ?? 500).end(JSON.stringify({ data: null, error: { code: error.code, message: error.message } }));
  }
});
await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
origin = `http://127.0.0.1:${(fixture.address() as { port: number }).port}`;
process.env.LOCAL_INPUT_ORIGIN = origin;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1344, height: 817 } });
  page.on('pageerror', error => console.error('UI:', error.message));
  await page.route('**/__qa/local-api/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/__qa/local-api', '');
    const response = await route.fetch({ url: origin + path });
    await route.fulfill({ response });
  });
  await page.route('**/__qa/full-input', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/styles.css');
    const {default:React}=await import('/node_modules/.vite/deps/react.js');
    const {default:ReactDOM}=await import('/node_modules/.vite/deps/react-dom_client.js');
    const {BuyinBrowserLoginPanel}=await import('/src/pages/product-selection/BuyinBrowserLoginPanel.tsx');
    const {createServerApi}=await import('/src/services/server-api.ts');
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(BuyinBrowserLoginPanel,{role:'platform_admin',kind:'video',api:createServerApi({baseUrl:'/__qa/local-api'}).videoBrowserLogin}));
    </script></body></html>` }));
  await page.goto('http://127.0.0.1:5173/__qa/full-input');
  await page.getByRole('button', { name: '登录原视频', exact: true }).click();
  const image = page.getByAltText('原视频登录页面');
  try { await image.waitFor({ timeout: 30_000 }); }
  catch (error) {
    const { status, error: sessionError } = await manager.get('local', 'tester');
    console.error('Session:', { status, error: sessionError });
    console.error('UI:', await page.locator('body').innerText());
    throw error;
  }
  await image.evaluate((element: HTMLImageElement) => element.decode());
  const box = (await image.boundingBox())!;
  const scale = Math.min(box.width / 1440, box.height / 900);
  const left = box.x + (box.width - 1440 * scale) / 2;
  const top = box.y + (box.height - 900 * scale) / 2;
  await page.mouse.move(left + 110 * scale, top + 110 * scale);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForResponse(response => response.url().endsWith('/command'));
  await page.mouse.down();
  await page.mouse.move(left + 300 * scale, top + 110 * scale, { steps: 10 });
  const deadline = Date.now() + 6000;
  while (value < 40 && Date.now() < deadline && !failures.length) await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(failures, [], 'input must not abort on a quick re-grab');
  assert.ok(value >= 40 && value <= 60, `range must move before release, value=${value}, inputs=${inputs}`);
  const held = await manager.get('local', 'tester');
  assert.equal(held.status, 'waiting');
  const before = await image.getAttribute('src');
  await page.waitForFunction(before => document.querySelector('.buyin-login-screen img')?.getAttribute('src') !== before, before);
  await image.evaluate(element => {
    (window as any).__inputFrames = 0;
    const observer = new MutationObserver(records => {
      (window as any).__inputFrames += records.filter(record => record.attributeName === 'src').length;
    });
    observer.observe(element, { attributes: true, attributeFilter: ['src'] });
    (window as any).__inputFrameObserver = observer;
  });
  // Keep moving instead of pausing for a frame: rendering cannot depend on an idle queue.
  for (let index = 0; index < 60; index++) {
    await page.mouse.move(left + (200 + index % 20 * 10) * scale, top + 110 * scale);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(await page.evaluate(() => (window as any).__inputFrames >= 2), 'frames must update during continuous movement');
  await page.evaluate(() => (window as any).__inputFrameObserver.disconnect());
  await page.mouse.move(left + 490 * scale, top + 110 * scale, { steps: 10 });
  await page.mouse.up();
  const finalDeadline = Date.now() + 6000;
  while (value < 95 && Date.now() < finalDeadline) await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(value >= 95, `range final value=${value}`);
  assert.deepEqual(failures, []);
  const footer = (await page.getByRole('button', { name: '刷新二维码' }).boundingBox())!;
  assert.ok(footer.y >= 0 && footer.y + footer.height <= 817, 'footer must stay in the viewport');
  const heldFrame = await image.getAttribute('src');
  await page.waitForFunction(before => document.querySelector('.buyin-login-screen img')?.getAttribute('src') !== before, heldFrame);
  await page.screenshot({ path: '.local/qa/remote-pointer/full-input.png', fullPage: true });
  const sessionId = held.id;
  const remoteClick = async (x: number, y: number) => {
    const rect = (await image.boundingBox())!;
    const zoom = Math.min(rect.width / 1440, rect.height / 900);
    await page.mouse.click(rect.x + (rect.width - 1440 * zoom) / 2 + x * zoom,
      rect.y + (rect.height - 900 * zoom) / 2 + y * zoom);
  };
  await remoteClick(700, 225);
  const loginDeadline = Date.now() + 15_000;
  while (!loginOpened && Date.now() < loginDeadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(loginOpened, 'visible official-style login entry must open automatically after navigation');
  assert.deepEqual(navigation, ['redirect', 'transition', 'home']);
  // Passing navigation/verification must not claim account login without a cookie.
  await new Promise(resolve => setTimeout(resolve, 1500));
  const pendingLogin = await manager.get('local', 'tester');
  assert.equal(pendingLogin.id, sessionId, 'navigation must retain the same browser session');
  assert.equal(pendingLogin.status, 'waiting');
  assert.equal(pendingLogin.error, undefined);
  assert.equal(accountConfirmed, false, 'the driver must not confirm an account on its own');
  await page.screenshot({ path: '.local/qa/remote-pointer/login-open.png', fullPage: true });
  await remoteClick(200, 225);
  await page.getByRole('status').filter({ hasText: '原视频账号已连接' }).waitFor({ timeout: 12_000 });
  const connected = await manager.get('local', 'tester');
  assert.equal(connected.id, sessionId);
  assert.equal(connected.status, 'ready');
  assert.equal(accountConfirmed, true);
  assert.deepEqual(failures, []);
  const lease = manager.acquire('local', 'tester');
  assert.match(lease.endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
  lease.release();
  await page.screenshot({ path: '.local/qa/remote-pointer/login-ready.png', fullPage: true });
  console.log('PASS production UI/client -> HTTP -> real route validation -> manager -> acknowledged stdio -> Python Douyin loop -> local Chrome: live drag; redirect; login entry opens; no false login; manual fixture confirmation; same-session ready and collector lease');
  await manager.cancel('local', 'tester', sessionId);
  process.env.LOCAL_INPUT_PROBE_DELAY = '5.5';
  value = 0;
  const slowSession = await manager.start('local', 'tester');
  const slowDeadline = Date.now() + 15_000;
  while ((await manager.get('local', 'tester')).status === 'starting' && Date.now() < slowDeadline) {
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.equal((await manager.get('local', 'tester')).status, 'waiting');
  const slowCommand = (phase: 'down' | 'move' | 'up', x: number) => manager.command('local', 'tester', slowSession.id,
    { type: 'pointer', phase, x, y: 110 });
  await assert.rejects(slowCommand('down', 300), /已取消本次操作/);
  await new Promise(resolve => setTimeout(resolve, 2000));
  const recovered = await manager.get('local', 'tester');
  assert.equal(recovered.id, slowSession.id);
  assert.equal(recovered.status, 'waiting', 'slow probe must not close the browser');
  assert.equal(value, 0, 'expired press must never reach the range input');
  await slowCommand('down', 110);
  await slowCommand('move', 300);
  await slowCommand('up', 490);
  const recoveryDeadline = Date.now() + 3000;
  while (value < 95 && Date.now() < recoveryDeadline) await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(value >= 95, `same-session input must recover after timeout: ${value}`);
  assert.equal((await manager.get('local', 'tester')).error, undefined);
  console.log('PASS real delayed Python probe: timeout preserves session; expired press is not executed; same browser accepts a new drag');
} finally {
  await browser.close(); await validatedApi.close();
  await new Promise<void>(resolve => fixture.close(() => resolve()));
  if (previousOrigin === undefined) delete process.env.LOCAL_INPUT_ORIGIN;
  else process.env.LOCAL_INPUT_ORIGIN = previousOrigin;
  if (previousDelay === undefined) delete process.env.LOCAL_INPUT_PROBE_DELAY;
  else process.env.LOCAL_INPUT_PROBE_DELAY = previousDelay;
}
