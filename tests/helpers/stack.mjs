// Shared setup for the suites that run against the real stack: seeded Postgres + dev server + mocked ESPN.
// Without DATABASE_URL_TEST the suites are skipped (not failed), so `npm test` still works on a laptop with no database.
import { before, after } from 'node:test';
import { resetAndSeed, testUrl } from './seed.mjs';
import { startServer } from './server.mjs';

export const skip = testUrl() ? false : 'DATABASE_URL_TEST is not set (needs a throwaway Postgres)';

export function useStack(opts = {}) {
  const ctx = { url: null };
  let server;
  before(async () => {
    if (skip) return;
    await resetAndSeed();
    server = await startServer(opts);
    ctx.url = server.url;
  });
  after(() => server && server.stop());
  ctx.get = async (path, init) => {
    const r = await fetch(ctx.url + path, init);
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, headers: Object.fromEntries(r.headers), text, json };
  };
  ctx.log = () => server?.log();
  return ctx;
}
