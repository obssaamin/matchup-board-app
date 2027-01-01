// Loading experience: skeleton screens while data loads, and the last data shown instantly on return visits.
import { test, expect, LIVE_GAME } from './fixtures.mjs';

const slow = (page, glob, ms = 1500) => page.route(glob, async (route) => { await new Promise((r) => setTimeout(r, ms)); await route.continue(); });

test.describe('skeletons', () => {
  for (const [name, hash, glob, shape] of [
    ['home', '/', '**/api/games*', '.skel-game'],
    ['game', `/#game/${LIVE_GAME}`, '**/api/match*', '.skel-row'],
    ['players hub', '/#proj', '**/api/projections*', '.skel-row'],
    ['player page', '/#player/BUF-QB', '**/api/player*', '.skel-row'],
  ]) {
    test(`${name} shows a skeleton shaped like the screen, not a spinner`, async ({ page }) => {
      await slow(page, glob);
      await page.goto(hash);
      const skel = page.locator('.skel');
      await expect(skel).toBeVisible();
      await expect(skel).toHaveAttribute('aria-busy', 'true');
      await expect(skel.locator(shape).first()).toBeVisible();
      await expect(page.locator('.spin')).toHaveCount(0);
      await expect(skel).toHaveCount(0, { timeout: 5000 });          // replaced once the data arrives
    });
  }

  test('skeleton shimmer stops for people who prefer reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await slow(page, '**/api/games*');
    await page.goto('/');
    const anim = await page.locator('.skel-game').first().evaluate((el) => getComputedStyle(el, '::after').animationName);
    expect(anim).toBe('none');
  });
});

test.describe('last-known data', () => {
  test('a return visit shows the last games instantly while it refreshes', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('a.game')).toHaveCount(2);
    await slow(page, '**/api/games*', 3000);
    await page.reload();
    await expect(page.locator('a.game')).toHaveCount(2, { timeout: 1000 });   // well before the 3 s response
    await expect(page.locator('.refreshing')).toBeVisible();
    await expect(page.locator('.skel')).toHaveCount(0);
    await expect(page.locator('.refreshing')).toHaveCount(0, { timeout: 6000 });
  });

  test('a game page opens from the last copy while it refreshes', async ({ page }) => {
    await page.goto(`/#game/${LIVE_GAME}`);
    await expect(page.locator('[data-pid="CHI-QB"]')).toBeVisible();
    await slow(page, '**/api/match*', 3000);
    await page.reload();
    await expect(page.locator('[data-pid="CHI-QB"]')).toBeVisible({ timeout: 1000 });
  });

  test('if the refresh fails, the last data stays with a quiet notice instead of an error screen', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('a.game')).toHaveCount(2);
    await page.route('**/api/games*', (route) => route.fulfill({ status: 500, json: { error: 'Database is waking up' } }));
    await page.reload();
    await expect(page.locator('a.game')).toHaveCount(2);
    await expect(page.locator('.stale-note')).toContainText('Showing saved data');
    await expect(page.getByRole('heading', { name: 'Could not load games' })).toHaveCount(0);
  });

  test('without saved data, a failed load still shows the error and retry', async ({ page }) => {
    await page.route('**/api/games*', (route) => route.fulfill({ status: 500, json: { error: 'Database is waking up' } }));
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Could not load games' })).toBeVisible();
  });

  test('the app works when the browser blocks storage', async ({ page }) => {
    await page.addInitScript(() => {
      const fail = () => { throw new DOMException('blocked', 'SecurityError'); };
      Object.defineProperty(window, 'localStorage', { get: fail });
    });
    await page.goto('/');
    await expect(page.locator('a.game')).toHaveCount(2);
    await page.goto(`/#game/${LIVE_GAME}`);
    await expect(page.locator('[data-pid="CHI-QB"]')).toBeVisible();
  });

  test('saved data is per week: another week never shows this week\'s games', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('a.game')).toHaveCount(2);
    const week14 = (url) => url.pathname === '/api/games' && url.searchParams.get('week') === '14';
    await page.route(week14, async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
    await page.getByRole('combobox', { name: 'Select week' }).selectOption('14');
    await expect(page.getByRole('link', { name: 'Chicago Bears at Buffalo Bills' })).toHaveCount(0, { timeout: 500 });
    await expect(page.locator('.skel-game').first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'New England Patriots at Buffalo Bills' })).toBeVisible({ timeout: 5000 });
  });
});
