// XSS: a player whose name is an HTML payload (seeded on NE) must render as text on every screen that shows him.
import { test, expect, UPCOMING_GAME } from './fixtures.mjs';

const PAYLOAD = '<img src=x onerror="window.__xss=1">';
const noXss = async (page) => {
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
};

test('players hub and player page', async ({ page }) => {
  await page.goto('/#proj');
  await page.getByRole('searchbox', { name: 'Search player or team' }).fill('evil');
  const row = page.locator('a.prj-row:visible');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(PAYLOAD);
  await noXss(page);
  await row.click();
  await expect(page.locator('h1')).toContainText(PAYLOAD);
  await noXss(page);
});

for (const tab of ['matchup', 'proj', 'stats', 'analysis']) {
  test(`game page, ${tab} tab`, async ({ page }) => {
    await page.goto(`/#game/${UPCOMING_GAME}/${tab}`);
    await expect(page.locator('.gbody')).toBeVisible();
    await expect(page.locator('.gbody')).not.toBeEmpty();
    await noXss(page);
  });
}

test('player sheet', async ({ page }) => {
  await page.goto(`/#game/${UPCOMING_GAME}`);
  await page.locator('[data-pid="NE-WR1"]').click();
  await expect(page.getByRole('dialog')).toContainText(PAYLOAD);
  await noXss(page);
});

test('lineup: the opponent\'s player names render as text', async ({ page }) => {
  await page.goto('/#lineup');
  await page.getByRole('textbox', { name: 'Sleeper username' }).fill('testcoach');
  await page.getByRole('button', { name: 'Find leagues' }).click();
  await page.getByRole('button', { name: /Test League/ }).click();
  await page.getByRole('button', { name: /Coach's Corner/ }).click();
  await page.locator('details.lu-opp summary').click();
  await expect(page.locator('details.lu-opp')).toContainText(PAYLOAD);
  await noXss(page);
});
