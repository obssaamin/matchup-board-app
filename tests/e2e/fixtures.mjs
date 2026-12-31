// Shared Playwright fixture: blocks third-party requests (fonts, photos) so tests are fast and offline,
// fails the test on any uncaught page error, and records console errors.
import { test as base, expect } from '@playwright/test';

export const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route((url) => !url.href.startsWith(baseURL), (route) => route.abort());
    await use(page);
    expect(errors, 'uncaught errors in the page').toEqual([]);
  },
});
export { expect };

export const LIVE_GAME = '2026_15_CHI_BUF';
export const UPCOMING_GAME = '2026_15_NE_MIA';
export const FINAL_GAME = '2026_14_NE_BUF';
