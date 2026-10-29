import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction, closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { closeQueues } from '../apps/server/src/infrastructure/jobs/queues.ts';
import { closeRedis } from '../apps/server/src/infrastructure/redis.ts';

// Use disposable copies and an in-process API; do not restart or reconfigure the live service.
const origin = 'http://127.0.0.1:5173';
const workspaceId = randomUUID(), organizationId = randomUUID(), userId = randomUUID();
const sourceWorkspaceId = '20000000-0000-0000-0000-000000000001';
const app = buildApp();
const browser = await chromium.launch({ headless: true });
let created = false;
try {
  await withTransaction(async (client) => {
    await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Disposable scoring verification']);
    await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, '评分验证']);
    await client.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, `${userId}@scoring-verification.invalid`, '评分验证']);
    await client.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [userId, workspaceId]);
    await client.query(`INSERT INTO products(workspace_id,external_platform,external_id,title,category_path,metadata,status)
      SELECT $1,external_platform,external_id,title,category_path,metadata,status FROM products
      WHERE workspace_id=$2 AND status='active' AND external_platform='doubao_search'`, [workspaceId, sourceWorkspaceId]);
    await client.query(`INSERT INTO product_metrics(workspace_id,product_id,period_start,period_end,metrics)
      SELECT $1,dest.id,pm.period_start,pm.period_end,pm.metrics FROM products original
      JOIN products dest ON dest.workspace_id=$1 AND dest.external_id=original.external_id AND dest.external_platform=original.external_platform
      JOIN LATERAL (SELECT * FROM product_metrics WHERE product_id=original.id ORDER BY period_end DESC,period_start DESC LIMIT 1) pm ON true
      WHERE original.workspace_id=$2`, [workspaceId, sourceWorkspaceId]);
  });
  created = true;
  const session = await createSession(userId, workspaceId);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors: string[] = [];
  const responses: { url: string; data: any }[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await context.route('**/api/**', async (route) => {
    const request = route.request();
    assert.equal(request.method(), 'GET', 'Browser verification must not submit mutations');
    const url = new URL(request.url());
    const response = await app.inject({ method: 'GET', url: url.pathname + url.search,
      headers: { authorization: `Bearer ${session.token}` } });
    if (url.pathname.endsWith('/product-selection/products')) responses.push({ url: url.search, data: response.json().data });
    await route.fulfill({ status: response.statusCode, contentType: response.headers['content-type'] as string,
      body: response.body });
  });
  await page.goto(origin + '/product-selection');
  await page.locator('.product-list-card time').first().waitFor();
  const first = responses.at(-1)!.data;
  const coffee = first.items.find((item: any) => item.title.includes('咖啡'));
  assert.ok(coffee, 'Collected coffee product should be in the first score-sorted page');
  assert.equal(coffee.score, 83.5);
  assert.equal(coffee.metrics.categoryEfficiencyRank, 1);
  const updatedAt = coffee.metadata.scoringUpdatedAt;
  const assertSameScore = () => {
    const item = responses.at(-1)!.data.items.find((item: any) => item.id === coffee.id);
    assert.ok(item);
    assert.equal(item.score, coffee.score);
    assert.equal(item.metrics.categoryEfficiencyRank, 1);
    assert.equal(item.metadata.scoringUpdatedAt, updatedAt);
  };
  const change = async (action: () => Promise<unknown>) => {
    const previous = responses.length;
    const received = page.waitForResponse((response) => response.url().includes('/product-selection/products') && responses.length > previous);
    await action();
    await received;
    await page.locator('.product-list-card time').first().waitFor();
  };
  await change(() => page.getByTestId('product.category.select.industry').selectOption('食品饮料'));
  assertSameScore();
  await change(() => page.getByTestId('product.category.select.industry').selectOption('全部行业'));
  assertSameScore();
  const keyword = page.getByTestId('product.filter.search');
  await change(() => keyword.fill('瑞幸'));
  assertSameScore();
  await mkdir('artifacts', { recursive: true });
  await page.locator('.product-list-card').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'artifacts/industry-scoring-desktop.png', fullPage: true });
  await page.getByRole('button', { name: '详情', exact: true }).first().click();
  await page.getByRole('dialog').getByText('行业内效率排名', { exact: true }).waitFor();
  await page.getByRole('dialog').getByText('评分更新时间（北京时间）', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.product-list-card time').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'artifacts/industry-scoring-mobile.png', fullPage: true });
  const layout = await page.locator('.product-list-card').first().evaluate((card) => {
    const rank = [...card.querySelectorAll('small')].find((item) => item.textContent === '行业内效率排名')!.getBoundingClientRect();
    const time = card.querySelector('.product-scoring-updated')!.getBoundingClientRect();
    return { overflow: card.scrollWidth > card.clientWidth, rankBottom: rank.bottom, timeTop: time.top,
      timeRight: time.right, viewport: window.innerWidth };
  });
  assert.equal(layout.overflow, false);
  assert.ok(layout.timeTop >= layout.rankBottom && layout.timeRight <= layout.viewport);
  assert.equal(await page.locator('vite-error-overlay').count(), 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, coffeeScore: coffee.score, rank: 1, updatedAt,
    checked: ['all-industries', 'food-industry', 'keyword', 'stable-timestamp', 'details', '1440x1000', '390x844', 'no-overlap'] }, null, 2));
} finally {
  await browser.close();
  await app.close();
  if (created) await withTransaction(async (client) => {
    for (const table of ['outbox_events', 'audit_logs', 'product_metrics', 'products', 'workspace_settings', 'sessions', 'memberships']) {
      await client.query(`DELETE FROM ${table} WHERE workspace_id=$1`, [workspaceId]);
    }
    await client.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
    await client.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
    await client.query('DELETE FROM users WHERE id=$1', [userId]);
  });
  await closeQueues();
  await closeRedis();
  await closeDatabase();
}
