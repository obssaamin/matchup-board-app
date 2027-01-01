// Lineup tab: connect a Sleeper league, then see your starters, bench, matchup and what to change.
// Sleeper is mocked server-side (tests/helpers/sleeper-mock.mjs): user "testcoach", half-PPR "Test League".
import { test, expect } from './fixtures.mjs';

async function connect(page) {
  await page.goto('/#lineup');
  await page.getByRole('textbox', { name: 'Sleeper username' }).fill('testcoach');
  await page.getByRole('button', { name: 'Find leagues' }).click();
  await page.getByRole('button', { name: /Test League/ }).click();
  await page.getByRole('button', { name: /Coach's Corner/ }).click();
  await expect(page.locator('.lu-row').first()).toBeVisible();
}
const rows = (page, group) => page.locator(`[data-group="${group}"] .lu-row`);

test('the bottom bar has Lineup between Players and Settings', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.nav a')).toHaveText(['Home', 'Players', 'Lineup', 'Settings']);
  await page.getByRole('link', { name: 'Lineup' }).click();
  await expect(page).toHaveURL(/#lineup$/);
  await expect(page.getByRole('heading', { name: 'Lineup' })).toBeVisible();
  await expect(page.locator('#nav-lineup')).toHaveAttribute('aria-current', 'page');
});

test.describe('connecting a league', () => {
  test('an unknown username explains what went wrong', async ({ page }) => {
    await page.goto('/#lineup');
    await page.getByRole('textbox', { name: 'Sleeper username' }).fill('nobody');
    await page.getByRole('button', { name: 'Find leagues' }).click();
    await expect(page.getByRole('alert')).toHaveText('No Sleeper user named nobody.');
  });

  test('username, then league, then team; your own team is marked', async ({ page }) => {
    await page.goto('/#lineup');
    await page.getByRole('textbox', { name: 'Sleeper username' }).fill('testcoach');
    await page.getByRole('textbox', { name: 'Sleeper username' }).press('Enter');
    const league = page.getByRole('button', { name: /Test League/ });
    await expect(league).toContainText('Half PPR · 3 teams');
    await league.click();
    const teams = page.locator('.lu-pick button');
    await expect(teams).toHaveCount(3);
    await expect(teams.first()).toContainText("Coach's Corner");
    await expect(teams.first()).toContainText('You');
    await teams.first().click();
    await expect(page.locator('.hhead p')).toHaveText('Test League · Week 15 · Half PPR');
  });

  test('the connection is remembered, and can be changed', async ({ page }) => {
    await connect(page);
    await page.reload();
    await expect(rows(page, 'starters')).toHaveCount(9);
    await expect(page.getByRole('textbox', { name: 'Sleeper username' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Change league' }).click();
    await expect(page.getByRole('textbox', { name: 'Sleeper username' })).toHaveValue('testcoach');
  });
});

test.describe('your lineup', () => {
  test.beforeEach(async ({ page }) => { await connect(page); });

  test('matchup card: both teams, live points, projected final and win chance', async ({ page }) => {
    const card = page.locator('.lu-match');
    await expect(card).toContainText("Coach's Corner");
    await expect(card).toContainText('9-5');
    await expect(card).toContainText('Rival');
    await expect(card.locator('.lu-live')).toHaveText(['31.3', '23.6']);
    await expect(card).toContainText('Projected final');
    await expect(card).toContainText(/\d+% to win/);
  });

  test('alerts say what to fix, most urgent first', async ({ page }) => {
    const alerts = page.getByRole('list', { name: 'Lineup alerts' }).getByRole('listitem');
    await expect(alerts).toHaveText(['NE RB is Out and in your RB slot.', 'Travis Kelce has no game this week.', 'Start Tyreek Hill over NE WR2 (+5.0 projected).']);
    await expect(alerts.nth(0)).toHaveClass(/\bbad\b/);
    await expect(alerts.nth(2)).toHaveClass(/\btip\b/);
  });

  test('starters in slot order with projection, live points, game and rating', async ({ page }) => {
    await expect(rows(page, 'starters').locator('.lu-slot')).toHaveText(['QB', 'RB', 'RB', 'WR', 'WR', 'TE', 'FLEX', 'K', 'DEF']);
    const allen = rows(page, 'starters').filter({ hasText: 'Josh Allen' });
    await expect(allen.locator('.lu-pts b')).toHaveText('24.9');
    await expect(allen.locator('.lu-pts span')).toHaveText('proj 22.0');
    await expect(allen).toContainText('vs CHI');
    await expect(allen.locator('.lu-st')).toHaveText('Live');
    await expect(allen.locator('.pill')).toHaveText('5.5');
    const wr = rows(page, 'starters').filter({ hasText: 'NE WR2' });
    await expect(wr.locator('.lu-pts b')).toHaveText('6.5');
    await expect(wr).toContainText('@ MIA');
    await expect(rows(page, 'starters').filter({ hasText: 'Travis Kelce' })).toContainText('Bye');
    await expect(rows(page, 'starters').filter({ hasText: 'NE RB' }).locator('.chip.dn')).toHaveText('Out');
  });

  test('the bench is sorted by projection, and players open their page', async ({ page }) => {
    await expect(rows(page, 'bench')).toHaveCount(4);
    await expect(rows(page, 'bench').first()).toContainText('Tyreek Hill');
    await rows(page, 'starters').filter({ hasText: 'Josh Allen' }).click();
    await expect(page.getByRole('heading', { name: 'Josh Allen' })).toBeVisible();
    await page.goBack();
    await expect(rows(page, 'starters')).toHaveCount(9);
    expect(await rows(page, 'starters').filter({ hasText: 'MIA D/ST' }).evaluate((el) => el.tagName)).not.toBe('A');
  });

  test('the opponent\'s lineup is folded away until asked for', async ({ page }) => {
    const opp = page.locator('details.lu-opp');
    await expect(opp).not.toHaveAttribute('open', '');
    await opp.locator('summary').click();
    await expect(opp.locator('.lu-row')).toHaveCount(9);
    await expect(opp).toContainText('Caleb Williams');
  });
});

test('Sleeper being down shows an error with a retry', async ({ page }) => {
  await connect(page);
  let fail = true;
  await page.route('**/api/lineup*', (route) => (fail ? route.fulfill({ status: 502, json: { error: 'Sleeper is unreachable (timeout). Try again in a moment.' } }) : route.continue()));
  // forget the saved copy of the lineup, but keep the connection
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('mb:v1:')).forEach((k) => localStorage.removeItem(k)));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Could not load your lineup' })).toBeVisible();
  await expect(page.getByText('Sleeper is unreachable')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(rows(page, 'starters')).toHaveCount(9);
});

test('the lineup refreshes by itself while a game is on', async ({ page }) => {
  await page.clock.install();
  await connect(page);
  let hits = 0;
  await page.route('**/api/lineup?league=*', (route) => { hits += 1; return route.continue(); });
  await page.clock.runFor(61_000);
  await expect.poll(() => hits).toBeGreaterThanOrEqual(1);
});

test('the error screen offers a way to change league', async ({ page }) => {
  await connect(page);
  await page.route('**/api/lineup?league=*', (route) => route.fulfill({ status: 503, json: { error: "Sleeper player data isn't loaded yet. It arrives with the next data sync." } }));
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('mb:v1:')).forEach((k) => localStorage.removeItem(k)));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Could not load your lineup' })).toBeVisible();
  await expect(page.getByText("Sleeper player data isn't loaded yet.")).toBeVisible();
  await page.getByRole('button', { name: 'Change league' }).click();
  await expect(page.getByRole('textbox', { name: 'Sleeper username' })).toHaveValue('testcoach');
});

test.describe('settings: fantasy league', () => {
  const card = (page) => page.locator('.card', { has: page.getByRole('heading', { name: 'Fantasy league' }) });

  test('not connected: says so and links to the Lineup tab', async ({ page }) => {
    await page.goto('/#prefs');
    await expect(card(page)).toContainText('Not connected');
    await card(page).getByRole('link', { name: 'Connect on the Lineup tab' }).click();
    await expect(page.getByRole('textbox', { name: 'Sleeper username' })).toBeVisible();
  });

  test('connected: shows the league and team, and can be disconnected', async ({ page }) => {
    await connect(page);
    await page.getByRole('link', { name: 'Settings' }).click();
    await expect(card(page)).toContainText('Test League');
    await expect(card(page)).toContainText("Coach's Corner");
    await expect(card(page)).toContainText('testcoach');
    await card(page).getByRole('button', { name: 'Disconnect league' }).click();
    await expect(card(page)).toContainText('Not connected');
    await page.getByRole('link', { name: 'Lineup', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Sleeper username' })).toHaveValue('testcoach');
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Sleeper username' })).toBeVisible();   // stays disconnected
  });

  test('disconnecting also forgets the saved lineup', async ({ page }) => {
    await connect(page);
    await page.goto('/#prefs');
    await card(page).getByRole('button', { name: 'Disconnect league' }).click();
    const saved = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('mb:v1:/api/lineup')));
    expect(saved).toEqual([]);
  });
});
