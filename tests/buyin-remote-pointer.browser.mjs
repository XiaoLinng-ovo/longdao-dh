import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = 'http://127.0.0.1:5173';
const output = new URL('../.local/qa/remote-pointer/', import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', route => route.abort('blockedbyclient'));
    await page.route('**/__qa/remote-pointer', route => route.fulfill({ contentType: 'text/html', body: [
      '<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main id="root"></main>',
      '<script type="module">',
      "import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;",
      "await import('/src/styles.css');",
      "const {default:React}=await import('/node_modules/.vite/deps/react.js');",
      "const {default:ReactDOM}=await import('/node_modules/.vite/deps/react-dom_client.js');",
      "const {BuyinBrowserLoginPanel}=await import('/src/pages/product-selection/BuyinBrowserLoginPanel.tsx');",
      "const canvas=document.createElement('canvas');canvas.width=1440;canvas.height=900;const ctx=canvas.getContext('2d');ctx.fillStyle='#eee';ctx.fillRect(0,0,1440,900);ctx.fillStyle='#222';ctx.font='32px sans-serif';ctx.fillText('LOCAL INPUT TEST',900,140);ctx.fillStyle='#138567';ctx.fillRect(950,450,350,30);",
      "const waiting={id:'test-session',status:'waiting',busy:false,width:1440,height:900,image:canvas.toDataURL('image/jpeg')};window.commands=[];const api={get:async()=>waiting,start:async()=>waiting,cancel:async()=>({id:'',status:'disconnected',busy:false}),command:async(id,value)=>{window.commands.push(value);return {accepted:true};}};",
      "ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(BuyinBrowserLoginPanel,{role:'platform_admin',kind:'video',api}));",
      '</script></body></html>',
    ].join('') }));
    await page.goto(origin + '/__qa/remote-pointer');
    await page.getByRole('button', { name: '登录原视频', exact: true }).click();
    const image = page.getByAltText('原视频登录页面');
    await image.waitFor();
    await image.evaluate(element => element.decode());
    const box = await image.boundingBox();
    const scale = Math.min(box.width / 1440, box.height / 900);
    const left = box.x + (box.width - 1440 * scale) / 2;
    const top = box.y + (box.height - 900 * scale) / 2;
    await page.mouse.move(left + 1000 * scale, top + 465 * scale);
    await page.mouse.down();
    await page.waitForFunction(() => window.commands.some(c => c.phase === 'down'));
    await page.mouse.move(left + 1100 * scale, top + 465 * scale, { steps: 5 });
    await page.waitForFunction(() => window.commands.some(c => c.phase === 'move'));
    assert.equal(await page.evaluate(() => window.commands.some(c => c.phase === 'up')), false);
    await page.mouse.up();
    await page.waitForFunction(() => window.commands.some(c => c.phase === 'up'));
    const commands = await page.evaluate(() => window.commands);
    assert.ok(Math.abs(commands[0].x - 1000) < 2);
    assert.ok(Math.abs(commands.at(-1).x - 1100) < 2);
    await page.screenshot({ path: fileURLToPath(new URL('viewport-' + width + '.png', output)), fullPage: true });
    await page.mouse.down();
    await page.getByRole('button', { name: '关闭原视频登录' }).evaluate(button => button.click());
    await page.waitForFunction(() => window.commands.some(c => c.phase === 'cancel'));
    await page.mouse.up();
    assert.deepEqual(errors, []);
    console.log('PASS production login component: live pointer, scaled coordinates, close release:', width);
    await page.close();
  }
} finally { await browser.close(); }
