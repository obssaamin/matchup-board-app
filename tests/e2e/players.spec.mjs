// Players hub, player page and settings.
import { test, expect } from './fixtures.mjs';

test('players hub ranks, filters by position and searches', async ({ page }) => {
  await page.goto('/#proj');
  await expect(page.getByRole('heading', { name: 'Players' })).toBeVisible();
  const rows = page.locator('a.prj-row:visible');
  await expect(rows.first()).toBeVisible();
  const first = Number(await rows.nth(0).locator('.pj b').textContent());
  const second = Number(await rows.nth(1).locator('.pj b').textContent());
  expect(first).toBeGreaterThanOrEqual(second);

  await page.locator('[data-ppos="QB"]').click();
  await expect(page.locator('[data-ppos="QB"]')).toHaveAttribute('aria-pressed', 'true');
  for (const pos of await rows.evaluateAll((els) => els.map((e) => e.dataset.pos))) expect(pos).toBe('QB');

  await page.locator('[data-ppos="ALL"]').click();
  await page.getByRole('searchbox', { name: 'Search player or team' }).fill('dandre swift');   // accents, case and apostrophes ignored
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("D'Andre Swift");
  await page.getByRole('searchbox', { name: 'Search player or team' }).fill('zzzz');
  await expect(page.getByText('No player or team matches.')).toBeVisible();
});

test('a finished week shows actual points next to the projection', async ({ page }) => {
  await page.goto('/#proj');
  await page.getByRole('combobox', { name: 'Select week' }).selectOption('14');
  const allen = page.locator('a.prj-row', { hasText: 'Josh Allen' });
  await expect(allen.locator('.pj b')).toHaveText('31.2');
  await expect(allen.locator('.pj')).toContainText('proj');
});

test('player page from the hub, and back keeps the list', async ({ page }) => {
  await page.goto('/#proj');
  await page.locator('a.prj-row', { hasText: 'Dalton Kincaid' }).click();
  await expect(page.getByRole('heading', { name: 'Dalton Kincaid' })).toBeVisible();
  await expect(page.locator('.phead .chip.dn')).toContainText('Questionable · Week 15 · Ankle');
  await expect(page.locator('#nav-proj')).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Players' })).toBeVisible();
});

test('settings shows the last successful sync', async ({ page }) => {
  await page.goto('/#prefs');
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  const data = page.locator('.card', { hasText: 'Data' });
  await expect(data.locator('.row', { hasText: 'Last sync' })).toContainText('2 h ago');
  await expect(data.locator('.row', { hasText: 'Season' })).toContainText('2026');
  await expect(data.locator('.row', { hasText: 'Rating scale' })).toContainText('10 is the easiest matchup');
});
