#!/usr/bin/env node
// Post-deploy smoke test: checks that a running deployment answers and that its data is fresh.
//
//   npm run smoke -- https://your-app.vercel.app        (or set SMOKE_URL)
//   MAX_SYNC_AGE_HOURS=36 npm run smoke -- <url>        how old the last sync may be (default 48)
//
// Exits 1 if any check fails, so CI can block on it. Reads only; never writes.
const base = (process.argv[2] || process.env.SMOKE_URL || '').replace(/\/$/, '');
const maxAge = Number(process.env.MAX_SYNC_AGE_HOURS || 48);
if (!/^https?:\/\//.test(base)) {
  console.error('usage: node scripts/smoke.mjs <base url>');
  process.exit(2);
}

const results = [];
async function check(name, fn) {
  const t = Date.now();
  try {
    const note = await fn();
    results.push({ ok: true, name, ms: Date.now() - t, note });
  } catch (e) {
    results.push({ ok: false, name, ms: Date.now() - t, note: e.message });
  }
}
async function get(path, { json = true } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);   // a cold Neon compute can take a few seconds
  try {
    const r = await fetch(base + path, { signal: ctrl.signal, headers: { accept: json ? 'application/json' : 'text/html' } });
    const body = json ? await r.json().catch(() => null) : await r.text();
    if (!r.ok) throw new Error(`${path} -> ${r.status}${body && body.error ? ` (${body.error})` : ''}`);
    return { r, body };
  } finally { clearTimeout(timer); }
}
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

let games = null;
await check('app shell', async () => {
  const { body } = await get('/', { json: false });
  must(body.includes('<title>Matchup Board</title>') && body.includes('/app.js'), 'index.html is not the app');
});
await check('static assets', async () => {
  for (const p of ['/app.js', '/styles.css']) await get(p, { json: false });
});
await check('data freshness (/api/status)', async () => {
  const { body } = await get('/api/status');
  must(body.lastSync, 'no successful sync yet');
  const hours = (Date.now() - new Date(body.lastSync)) / 36e5;
  must(hours <= maxAge, `last sync was ${hours.toFixed(1)} h ago (limit ${maxAge} h)`);
  return `${hours.toFixed(1)} h ago`;
});
await check('games (/api/games)', async () => {
  const { body, r } = await get('/api/games');
  must(Array.isArray(body.games) && body.weeks.length, 'no weeks or games');
  must(/s-maxage/.test(r.headers.get('cache-control') || ''), 'edge cache header missing');
  games = body.games;
  return `${body.games.length} games in week ${body.week}`;
});
await check('matchup (/api/match)', async () => {
  must(games && games.length, 'no game to open');
  const { body } = await get(`/api/match?game=${encodeURIComponent(games[0].id)}`);
  must(body.game && body.teams, 'missing game or teams');
});
await check('projections (/api/projections)', async () => {
  const { body } = await get('/api/projections');
  must(Array.isArray(body.players), 'players is not a list');
  return `${body.players.length} players`;
});
await check('validation (/api/match without a game)', async () => {
  const r = await fetch(base + '/api/match');
  must(r.status === 400, `expected 400, got ${r.status}`);
});

for (const x of results) console.log(`${x.ok ? 'PASS' : 'FAIL'}  ${x.name.padEnd(42)} ${String(x.ms).padStart(5)} ms${x.note ? `  ${x.note}` : ''}`);
const failed = results.filter((x) => !x.ok).length;
console.log(failed ? `\n${failed} check(s) failed against ${base}` : `\nAll checks passed against ${base}`);
process.exit(failed ? 1 : 0);
