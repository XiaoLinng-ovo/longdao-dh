import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';

test('core mock workflow runs from product selection through direct fission generation', async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page).toHaveURL(/\/product-selection/);
  await expect(page.getByRole('heading', { level: 2, name: '从高潜商品开始' })).toBeVisible();

  await expect(page.getByRole('heading', { level: 4, name: '花知晓小雏菊腮红' })).toBeVisible();
  await page.getByRole('button', { name: '选择花知晓小雏菊腮红' }).click();
  await expect(page.getByText('已勾选 1 个商品')).toBeVisible();

  await page.getByRole('button', { name: '确认商品，筛选素材' }).click();
  await expect(page).toHaveURL(/\/video-materials/);
  await expect(page.getByRole('heading', { level: 2, name: '匹配高转化内容' })).toBeVisible();

  await expect(page.getByText('黄皮腮红怎么选？这块真的显白')).toBeVisible();
  await page.getByTestId('video.select.v1').click();
  await expect(page.getByText('已勾选 1 个爆款视频')).toBeVisible();

  await page.getByRole('button', { name: '确认视频，开始裂变分析' }).click();
  await expect(page).toHaveURL(/\/content-fission/);
  await expect(page.getByRole('heading', { level: 2, name: '让一条内容变成一组增长素材' })).toBeVisible();

  await page.getByTestId('content.storyboard.generate').click();
  await expect(page.getByTestId('content.video.generate')).toHaveCount(0);
  await page.getByTestId('content.fission.generate').click();
  await expect(page.getByText('裂变视频 1')).toBeVisible();
  await expect(page.getByTestId('content.fission.approve')).toHaveCount(0);
  await expect(page.getByTestId('content.push.adflow')).toHaveCount(0);

  await expect(page.getByTestId('content.export.zip')).toBeVisible();
  await expect(page.getByTestId('content.export.zip')).toBeDisabled();
  await expect(page.getByTestId('content.export')).toHaveText('导出素材表');
  await expect(page.getByTestId('content.export.json')).toBeHidden();

  const excelDownload = page.waitForEvent('download');
  await page.getByTestId('content.export').click();
  const excel = await excelDownload;
  expect(excel.suggestedFilename()).toBe('视频素材表.xlsx');
  const workbook = unzipSync(await readFile((await excel.path())!));
  expect(workbook['xl/worksheets/sheet1.xml']).toBeDefined();
  expect(strFromU8(workbook['xl/workbook.xml'])).toContain('视频素材表');
  const cells = strFromU8(workbook['xl/sharedStrings.xml'] ?? workbook['xl/worksheets/sheet1.xml']);
  for (const header of ['标题', '时长（秒）', '口播', '发布文案']) expect(cells).toContain(header);
  expect(cells).toContain('裂变视频 1');

  await page.locator('.fission-export-advanced > summary').click();
  await expect(page.getByTestId('content.export.json')).toBeVisible();
  const jsonDownload = page.waitForEvent('download');
  await page.getByTestId('content.export.json').click();
  const json = await jsonDownload;
  expect(json.suggestedFilename()).toBe('fission-materials.json');
  expect(JSON.parse(await readFile((await json.path())!, 'utf8'))).toContain('裂变视频 1');
  await page.locator('.fission-export-advanced > summary').click();
  await page.locator('.fission-results').screenshot({ path: testInfo.outputPath('exports-desktop.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.fission-results').scrollIntoViewIfNeeded();
  await page.locator('.fission-export-advanced > summary').click();
  for (const selector of ['[data-testid="content.export.zip"]', '[data-testid="content.export"]', '.fission-export-advanced > summary', '[data-testid="content.export.json"]']) {
    const bounds = await page.locator(selector).boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  }
  await page.locator('.fission-results').screenshot({ path: testInfo.outputPath('exports-mobile.png') });
  expect(pageErrors).toEqual([]);
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
});
