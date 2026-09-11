import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
const h2 = await page.locator('h2').allTextContents();
const loginBtn = await page.locator('[data-testid="login.submit"]').count();
console.log('H2=' + JSON.stringify(h2) + ' loginBtn=' + loginBtn);
await browser.close();
