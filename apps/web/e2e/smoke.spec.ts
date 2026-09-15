import { test, expect } from '@playwright/test';

test('web app boots and redirects to dashboard', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
});
