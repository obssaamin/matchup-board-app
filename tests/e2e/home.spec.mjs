// Home screen: this week's games, live scores, the week picker, and the error state.
import { test, expect, LIVE_GAME } from './fixtures.mjs';

test('shows this week with a live score and an upcoming line', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Games' })).toBeVisible();
  await expect(page.locator('.hhead p')).toHaveText(/^Week 15 · /);
  await expect(page.getByRole('combobox', { name: 'Select week' })).toHaveValue('15');

  const live = page.getByRole('link', { name: 'Chicago Bears at Buffalo Bills' });
  await expect(live).toContainText('Q3 4:21');                   // from /api/scores (mocked ESPN)
  await expect(live.locator('.sc')).toHaveText(['21', '17']);
  await expect(live.locator('.tm.win')).toContainText('Chicago Bears');

  const upcoming = page.getByRole('link', { name: 'New England Patriots at Miami Dolphins' });
  await expect(upcoming).toContainText('NE -2.5');
  await expect(upcoming).toContainText('O/U 42');
  await expect(upcoming.locator('.sc')).toHaveCount(0);

  await expect(page.locator('.foot')).toHaveText('Data updated 2 h ago');
  await expect(page.locator('#nav-home')).toHaveAttribute('aria-current', 'page');
});

test('week picker loads a finished week with final scores', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Select week' }).selectOption('14');
  const g = page.getByRole('link', { name: 'New England Patriots at Buffalo Bills' });
  await expect(g).toContainText('Final');
  await expect(g.locator('.sc')).toHaveText(['20', '27']);
  await expect(g.locator('.tm.lose')).toContainText('New England');
});

test('tapping a game opens its matchup page', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Chicago Bears at Buffalo Bills' }).click();
  await expect(page).toHaveURL(new RegExp(`#game/${LIVE_GAME}$`));
  await expect(page.locator('.kick')).toContainText('Week 15');
});

test('a failed load shows an error with a working retry', async ({ page }) => {
  let fail = true;
  await page.route('**/api/games*', (route) => (fail ? route.fulfill({ status: 500, json: { error: 'Database is waking up' } }) : route.continue()));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Could not load games' })).toBeVisible();
  await expect(page.getByText('Database is waking up')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('link', { name: 'Chicago Bears at Buffalo Bills' })).toBeVisible();
});

test('the home screen still works when live scores are down', async ({ page }) => {
  await page.route('**/api/scores', (route) => route.fulfill({ status: 502, json: { error: 'down' } }));
  await page.goto('/');
  const live = page.getByRole('link', { name: 'Chicago Bears at Buffalo Bills' });
  await expect(live).toContainText('In progress');
});

test('an empty database explains what to do', async ({ page }) => {
  await page.route('**/api/games*', (route) => route.fulfill({ json: { season: null, week: null, currentWeek: null, weeks: [], games: [] } }));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'No games yet' })).toBeVisible();
});
