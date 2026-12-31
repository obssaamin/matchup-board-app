// Smoke test, run on phone and desktop. Also usable against a deployment:
//   E2E_BASE_URL=https://your-app.vercel.app npx playwright test smoke
// (it then reads whatever data is live, so it checks structure, not seeded values).
import { test, expect } from './fixtures.mjs';

test('every main screen loads without errors', async ({ page }) => {
  const failed = [];
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500 && !r.url().includes('/api/scores')) failed.push(`${r.status()} ${r.url()}`); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Games' })).toBeVisible();
  const game = page.locator('a.game').first();
  if (await game.count()) {
    await game.click();
    await expect(page.locator('.tabs')).toBeVisible();
  }
  await page.getByRole('link', { name: 'Players' }).click();
  await expect(page.getByRole('heading', { name: 'Players' })).toBeVisible();
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  expect(failed).toEqual([]);
});

test('the page fits the screen with no sideways scroll', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Games' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
