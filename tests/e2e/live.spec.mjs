// Live mode: what changed since the last refresh is easy to see, and the score stays in view.
import { test, expect, LIVE_GAME } from './fixtures.mjs';

// Serves the real /api/live first, then the same response with Allen 6 points higher and BUF 7 points higher.
async function scoreBetweenRefreshes(page) {
  let n = 0;
  await page.route('**/api/live*', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    if (n++ > 0) {
      for (const p of body.players) if (p.name === 'Josh Allen') p.ppr = Math.round((p.ppr + 6) * 10) / 10;
      body.game.score.home += 7;
    }
    await route.fulfill({ response: res, json: body });
  });
}

test.beforeEach(async ({ page }) => {
  await scoreBetweenRefreshes(page);
  await page.goto(`/#game/${LIVE_GAME}/live`);
  await expect(page.locator('.lrow', { hasText: 'Josh Allen' })).toBeVisible();
});

test('the first load shows no changes', async ({ page }) => {
  await expect(page.locator('.delta')).toHaveCount(0);
  await expect(page.locator('.bump')).toHaveCount(0);
});

test('a player who scored shows the points gained and a highlight', async ({ page }) => {
  await page.getByRole('button', { name: 'Refresh' }).click();
  const allen = page.locator('.lrow', { hasText: 'Josh Allen' });
  await expect(allen.locator('.lp b')).toHaveText('30.9');
  await expect(allen.locator('.delta')).toHaveText('+6.0');
  await expect(allen.locator('.lp b')).toHaveClass(/\bbump\b/);
  await expect(page.locator('.lrow', { hasText: 'DJ Moore' }).locator('.delta')).toHaveCount(0);
});

test('the team score that changed is highlighted too', async ({ page }) => {
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('.lvteams')).toContainText('BUF 24');
  await expect(page.locator('.lvteams .home b')).toHaveClass(/\bbump\b/);
  await expect(page.locator('.lvteams .away b')).not.toHaveClass(/\bbump\b/);
});

test('changes are announced to screen readers', async ({ page }) => {
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('[aria-live="polite"].sr')).toContainText('Josh Allen +6.0');
});

test('the highlight fades but the gain stays until the next refresh', async ({ page }) => {
  await page.getByRole('button', { name: 'Refresh' }).click();
  const b = page.locator('.lrow', { hasText: 'Josh Allen' }).locator('.lp b');
  await expect(b).toHaveClass(/\bbump\b/);
  await expect(b).not.toHaveClass(/\bbump\b/, { timeout: 4000 });
  await expect(page.locator('.lrow', { hasText: 'Josh Allen' }).locator('.delta')).toHaveText('+6.0');
});

test('the score bar stays pinned while the list scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 600 });
  await page.locator('#screen').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const box = await page.locator('.lvhead').boundingBox();
  const screen = await page.locator('#screen').boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(screen.y - 1);
  expect(box.y).toBeLessThan(screen.y + 10);
});
