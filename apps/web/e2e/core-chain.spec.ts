import { test, expect } from '@playwright/test';

test('core mock workflow runs from redirect through product, video, fission, adflow, and finance', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole('heading', { level: 2, name: '品牌增长驾驶舱' })).toBeVisible();
  await expect(page.getByRole('button', { name: '开始新流程' })).toBeVisible();

  await page.getByRole('button', { name: '开始新流程' }).click();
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
  await page.getByTestId('content.video.generate').click();
  await page.getByTestId('content.fission.generate').click();
  await expect(page.getByText('裂变视频 1')).toBeVisible();
  await page.getByTestId('content.fission.approve').click();
  await page.getByTestId('content.push.adflow').click();

  await expect(page).toHaveURL(/\/adflow/);
  await expect(page.getByRole('heading', { level: 2, name: '智能投放计划' })).toBeVisible();
  await expect(page.getByText('账户余额充足')).toBeVisible();

  await page.getByRole('button', { name: /龙道数据集团/ }).click();
  await expect(page.getByRole('link', { name: '财务看板' })).toBeVisible();
  await page.getByRole('link', { name: '财务看板' }).click();
  await expect(page).toHaveURL(/\/finance/);
  await expect(page.getByRole('heading', { level: 2, name: '经营与财务看板' })).toBeVisible();
});
