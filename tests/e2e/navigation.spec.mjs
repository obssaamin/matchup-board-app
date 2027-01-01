// Game page navigation for one-handed use: swipe between tabs, remembered tab and side, keyboard tabs.
import { test, expect, LIVE_GAME, UPCOMING_GAME } from './fixtures.mjs';

const selected = (page) => page.locator('[role="tab"][aria-selected="true"]');

// Synthetic touch swipe across an element: dx/dy in pixels, starting at the element's centre (or a given point).
async function swipe(page, selector, dx, dy = 0, at = null) {
  await page.locator(selector).first().evaluate((el, { dx, dy, at }) => {
    const r = el.getBoundingClientRect();
    const x0 = at ? at.x : r.left + r.width / 2, y0 = at ? at.y : r.top + Math.min(r.height / 2, 200);
    const target = document.elementFromPoint(x0, y0) || el;
    const touch = (x, y) => new Touch({ identifier: 1, target, clientX: x, clientY: y });
    const fire = (type, x, y) => target.dispatchEvent(new TouchEvent(type, {
      bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch(x, y)], changedTouches: [touch(x, y)] }));
    fire('touchstart', x0, y0);
    for (let i = 1; i <= 5; i++) fire('touchmove', x0 + (dx * i) / 5, y0 + (dy * i) / 5);
    fire('touchend', x0 + dx, y0 + dy);
  }, { dx, dy, at });
}

test.describe('swipe between tabs', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`/#game/${LIVE_GAME}`);
    await expect(selected(page)).toHaveText('Matchup');
  });

  test('swiping left and right moves one tab at a time', async ({ page }) => {
    await swipe(page, '.gbody', -150);
    await expect(selected(page)).toHaveText('Projections');
    await swipe(page, '.gbody', -150);
    await expect(selected(page)).toHaveText(/Live/);
    await swipe(page, '.gbody', 150);
    await expect(selected(page)).toHaveText('Projections');
  });

  test('swiping past either end does nothing', async ({ page }) => {
    await swipe(page, '.gbody', 150);
    await expect(selected(page)).toHaveText('Matchup');
    await page.goto(`/#game/${LIVE_GAME}/analysis`);
    await swipe(page, '.gbody', -150);
    await expect(selected(page)).toHaveText('Analysis');
  });

  test('short or mostly vertical swipes are scrolling, not tab changes', async ({ page }) => {
    await swipe(page, '.gbody', -30);
    await swipe(page, '.gbody', -120, 160);
    await expect(selected(page)).toHaveText('Matchup');
  });

  test('a swipe inside a sideways-scrolling stats table scrolls the table', async ({ page }) => {
    await page.locator('#swap').click();                                      // Buffalo's offense has game logs
    await page.getByRole('tab', { name: 'Stats' }).click();
    const allen = page.locator('details.srow', { hasText: 'Allen' }).first();
    if (!(await allen.getAttribute('open') !== null)) await allen.locator('summary').click();
    const table = allen.locator('.tw');
    await expect(table).toBeVisible();
    await table.evaluate((el) => { el.style.maxWidth = '120px'; });       // make sure it can scroll sideways
    const box = await table.boundingBox();
    await swipe(page, '.gbody', -100, 0, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await expect(selected(page)).toHaveText('Stats');
  });
});

test('the tab is kept in the address, so reload and share land on it', async ({ page }) => {
  await page.goto(`/#game/${LIVE_GAME}`);
  await page.getByRole('tab', { name: 'Stats' }).click();
  await expect(page).toHaveURL(new RegExp(`#game/${LIVE_GAME}/stats$`));
  await page.reload();
  await expect(selected(page)).toHaveText('Stats');
});

test('changing tabs does not pile up history entries', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Chicago Bears at Buffalo Bills' }).click();
  for (const t of ['Projections', 'Stats', 'Analysis']) await page.getByRole('tab', { name: t }).click();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Games' })).toBeVisible();
});

test('the last tab used is where the next game opens', async ({ page }) => {
  await page.goto(`/#game/${LIVE_GAME}`);
  await page.getByRole('tab', { name: /Live/ }).click();
  await page.getByRole('link', { name: 'Back to games' }).click();
  await page.getByRole('link', { name: 'New England Patriots at Miami Dolphins' }).click();
  await expect(selected(page)).toHaveText(/Live/);
});

test('the side chosen with Switch is remembered for that game only', async ({ page }) => {
  await page.goto(`/#game/${LIVE_GAME}`);
  await page.locator('#swap').click();
  await expect(page.locator('.side').first()).toContainText('Bills');
  await page.getByRole('link', { name: 'Back to games' }).click();
  await page.getByRole('link', { name: 'Chicago Bears at Buffalo Bills' }).click();
  await expect(page.locator('.side').first()).toContainText('Bills');
  await page.goto(`/#game/${UPCOMING_GAME}`);
  await expect(page.locator('.side').first()).toContainText('Patriots');     // away offense first, as always
  await page.goto(`/#game/${LIVE_GAME}`);                                     // A, then B, then A again
  await expect(page.locator('.side').first()).toContainText('Bills');
});

test('arrow keys move between tabs', async ({ page }) => {
  await page.goto(`/#game/${LIVE_GAME}`);
  await page.getByRole('tab', { name: 'Matchup' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(selected(page)).toHaveText('Projections');
  await expect(page.getByRole('tab', { name: 'Projections' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(selected(page)).toHaveText('Matchup');
  await page.keyboard.press('End');
  await expect(selected(page)).toHaveText('Analysis');
});
