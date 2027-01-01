// Game page: field view, player sheet, side switch, and each tab.
import { test, expect, LIVE_GAME, FINAL_GAME } from './fixtures.mjs';

test.beforeEach(async ({ page }) => {
  await page.goto(`/#game/${LIVE_GAME}`);
  await expect(page.locator('.lock')).toBeVisible();
});

test('field shows both lineups and a player sheet opens and closes', async ({ page }) => {
  await expect(page.locator('.side').first()).toContainText('Bears');
  await expect(page.locator('.side').first()).toContainText('Offense');
  const qb = page.locator('[data-pid="CHI-QB"]');
  await expect(qb).toHaveAttribute('aria-label', /Williams, number 18, QB, matchup rating \d+\.\d/);
  await qb.click();
  const sheet = page.getByRole('dialog', { name: 'Caleb Williams details' });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('of 10');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await page.locator('[data-pid="CHI-QB"]').click();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('#sheet')).toBeHidden();
});

test('switch puts the other offense on the field', async ({ page }) => {
  await page.locator('#swap').click();
  await expect(page.locator('.side').first()).toContainText('Bills');
  await expect(page.locator('[data-pid="BUF-QB"]')).toBeVisible();
  await expect(page.locator('[data-pid="CHI-QB"]')).toHaveCount(0);
});

test('projections tab lists both teams, highest first, with injury notes', async ({ page }) => {
  await page.getByRole('tab', { name: 'Projections' }).click();
  await expect(page.getByRole('tab', { name: 'Projections' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.sgroup')).toHaveText(['Bears', 'Bills']);
  const bills = page.locator('details.srow.prj', { hasText: 'Allen' });
  await expect(bills.first()).toBeVisible();
  await expect(page.locator('details.srow.prj', { hasText: 'Moore' }).first()).toBeVisible();
  const pts = await page.locator('details.srow.prj .pj b').allTextContents();
  expect(pts.length).toBeGreaterThan(10);
  await bills.first().locator('summary').click();
  await expect(bills.first().locator('.pbody')).toBeVisible();                 // tap a name to see the drivers
  await expect(page.locator('.gbody')).not.toContainText('CHI WR2');           // Out: not projected
});

test('live tab shows running PPR, the score and the position filter', async ({ page }) => {
  await page.getByRole('tab', { name: /Live/ }).click();
  await expect(page.locator('.lvteams')).toContainText('CHI 21');
  await expect(page.locator('.lvteams')).toContainText('BUF 17');
  await expect(page.locator('.lvst')).toContainText('3rd Quarter');
  const allen = page.locator('.lrow', { hasText: 'Josh Allen' });
  await expect(allen.locator('.lp b')).toHaveText('24.9');
  await expect(allen).toContainText('On pace for');
  await page.locator('[data-lpos="WR"]').click();
  await expect(page.locator('.lrow', { hasText: 'Josh Allen' })).toHaveCount(0);
  await expect(page.locator('.lrow', { hasText: 'DJ Moore' })).toBeVisible();
});

test('live tab auto-refreshes and keeps the last numbers when a refresh fails', async ({ page }) => {
  await page.clock.install();
  await page.goto(`/#game/${LIVE_GAME}/live`);
  await expect(page.locator('.lrow', { hasText: 'Josh Allen' })).toBeVisible();
  let hits = 0;
  await page.route('**/api/live*', (route) => { hits += 1; return route.fulfill({ status: 502, json: { error: 'feed timeout' } }); });
  await page.clock.runFor(16_000);                                             // refreshes every 15 s while in play
  await expect(page.getByText('Refresh failed (feed timeout)')).toBeVisible();
  await expect(page.locator('.lrow', { hasText: 'Josh Allen' })).toBeVisible();
  expect(hits).toBe(1);
});

test('manual Refresh keeps the last numbers when it fails', async ({ page }) => {
  await page.getByRole('tab', { name: /Live/ }).click();
  await expect(page.locator('.lrow', { hasText: 'Josh Allen' })).toBeVisible();
  await page.route('**/api/live*', (route) => route.fulfill({ status: 502, json: { error: 'feed timeout' } }));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('Refresh failed (feed timeout)')).toBeVisible();
  await expect(page.locator('.lrow', { hasText: 'Josh Allen' })).toBeVisible();
});

test('stats and analysis tabs render for every starter', async ({ page }) => {
  await page.getByRole('tab', { name: 'Stats' }).click();
  await expect(page.locator('details.srow').first()).toHaveAttribute('open', '');
  await page.getByRole('tab', { name: 'Analysis' }).click();
  await expect(page.locator('.pair', { hasText: 'Quarterback vs pass rush' })).toBeVisible();
});

test('deep links open the right tab and back returns home', async ({ page }) => {
  await page.goto(`/#game/${FINAL_GAME}/proj`);
  await expect(page.getByRole('tab', { name: 'Projections' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.kick')).toContainText('Final');
  await page.getByRole('link', { name: 'Back to games' }).click();
  await expect(page.getByRole('heading', { name: 'Games' })).toBeVisible();
});

test('an unknown game shows an error, not a blank page', async ({ page }) => {
  await page.goto('/#game/1999_01_AAA_BBB');
  await expect(page.getByRole('heading', { name: 'Could not load this game' })).toBeVisible();
  await expect(page.getByText('game not found')).toBeVisible();
});

// ---- rating scale: 10 is the easiest matchup (best for the player), 0 the hardest ----------------
// Seeded offensive ratings run from 0.0 (QB) to 7.0 (RT); see tests/helpers/seed.mjs.
test('low ratings are colored and labeled hard, high ones favorable', async ({ page }) => {
  await expect(page.locator('[data-pid="CHI-QB"] .pill')).toHaveText('0.0');
  await expect(page.locator('[data-pid="CHI-QB"] .pill')).toHaveClass(/\bhard\b/);
  await expect(page.locator('[data-pid="CHI-RT"] .pill')).toHaveText('7.0');
  await expect(page.locator('[data-pid="CHI-RT"] .pill')).toHaveClass(/\beasy\b/);
  await page.locator('[data-pid="CHI-RT"]').click();
  await expect(page.getByRole('dialog')).toContainText('of 10 · Favorable');
  await page.keyboard.press('Escape');
  await page.locator('[data-pid="CHI-QB"]').click();
  await expect(page.getByRole('dialog')).toContainText('of 10 · Hard');
});

test('analysis names the lowest rating as the hardest spot', async ({ page }) => {
  await page.getByRole('tab', { name: 'Analysis' }).click();
  await expect(page.locator('.summary')).toContainText('Williams (QB, 0.0)');
  await expect(page.locator('.gbody')).toContainText('10 is the easiest matchup');
});

// ---- jersey numbers on the matchup tab --------------------------------------------------------
test('names on the field and in the player sheet carry the jersey number', async ({ page }) => {
  await expect(page.locator('[data-pid="CHI-QB"] .nm')).toHaveText('Williams #18');
  await expect(page.locator('[data-pid="BUF-MLB"] .num')).toHaveText('#50');
  await expect(page.locator('[data-pid="CHI-TE"] .nm')).toHaveText('TE');          // no number on file: nothing shown
  await expect(page.locator('.field')).not.toContainText('#null');
  await page.locator('[data-pid="CHI-QB"]').click();
  await expect(page.getByRole('dialog', { name: 'Caleb Williams details' }).getByRole('heading')).toHaveText('Caleb Williams #18');
});

test('jersey numbers stay fully visible on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const clipped = await page.locator('.field .num').evaluateAll((els) => els.filter((el) => {
    const n = el.getBoundingClientRect(), b = el.closest('.pl').getBoundingClientRect();
    return !n.width || el.scrollWidth > el.clientWidth || n.left < b.left - 1 || n.right > b.right + 1;
  }).length);
  expect(clipped).toBe(0);
  expect(await page.locator('.field .num').count()).toBeGreaterThan(15);
});

test('ratings on the crowded line of scrimmage stay level', async ({ page }) => {
  const tops = await page.locator('.field .rows').first().locator('.prow').last().locator('.pill').evaluateAll(
    (els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(tops.length).toBeGreaterThan(6);
  expect(new Set(tops).size).toBe(1);
});

// ---- analysis sentences ------------------------------------------------------------------------
test('analysis reads the same after a reload and differently for another game', async ({ page }) => {
  const read = async () => {
    await expect(page.locator('.pair').first()).toBeVisible();
    return page.locator('.summary p, .pair > p').allTextContents();
  };
  await page.getByRole('tab', { name: 'Analysis' }).click();
  const first = await read();
  await page.reload();
  expect(await read()).toEqual(first);
  await page.goto(`/#game/${FINAL_GAME}/analysis`);
  await expect(page.locator('.summary')).toContainText('Patriots');
  expect(await read()).not.toEqual(first);
});

test('analysis leads with the biggest rating gap', async ({ page }) => {
  await page.getByRole('tab', { name: 'Analysis' }).click();
  await expect(page.locator('.pair').first()).toBeVisible();
  const gaps = await page.locator('.pair').evaluateAll((els) => els.map((el) => {
    const [a, b] = [...el.querySelectorAll('.pill')].map((x) => Number(x.textContent));
    return Math.round(Math.abs(a - b) * 10) / 10;
  }));
  expect(gaps.length).toBeGreaterThan(3);
  expect(gaps).toEqual([...gaps].sort((x, y) => y - x));
});
