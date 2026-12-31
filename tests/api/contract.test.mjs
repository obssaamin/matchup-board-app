// API contract tests: each endpoint's HTTP behaviour as the frontend (and any other client) sees it.
// Response shapes are checked with a tiny schema helper so a renamed or missing field fails here, not on a phone.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { useStack, skip } from '../helpers/stack.mjs';
import { LIVE_GAME } from '../helpers/seed.mjs';

// shape(value, spec): spec is a type name, [itemSpec], { key: spec }, or 'x?' for nullable.
function shape(v, spec, at = '$') {
  if (typeof spec === 'string') {
    if (spec.endsWith('?')) { if (v === null || v === undefined) return; spec = spec.slice(0, -1); }
    const t = Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v;
    assert.equal(t, spec, `${at} should be ${spec}, got ${t}`);
    return;
  }
  if (Array.isArray(spec)) { assert.ok(Array.isArray(v), `${at} should be an array`); v.forEach((x, i) => shape(x, spec[0], `${at}[${i}]`)); return; }
  assert.equal(typeof v, 'object', `${at} should be an object`);
  for (const [k, s] of Object.entries(spec)) shape(v[k], s, `${at}.${k}`);
}

const TEAM = { abbr: 'string', name: 'string', nick: 'string', color: 'string?', score: 'number?' };
const WEEK = { week: 'number', type: 'string', first: 'string', last: 'string' };
const MARKET = { spread: 'number', total: 'number', favorite: 'string?', line: 'string', implied: { home: 'number', away: 'number' } };

describe('API contract', { skip }, () => {
  const s = useStack();

  test('GET /api/games', async () => {
    const r = await s.get('/api/games');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /^application\/json/);
    shape(r.json, { season: 'number', week: 'number', currentWeek: 'number', weeks: [WEEK],
      games: [{ id: 'string', week: 'number', kickoff: 'string', status: 'string', stadium: 'string?', market: MARKET, away: TEAM, home: TEAM }] });
    assert.ok(r.json.games.every((g) => ['final', 'live', 'upcoming'].includes(g.status)));
  });

  test('GET /api/match', async () => {
    const r = await s.get(`/api/match?game=${LIVE_GAME}`);
    assert.equal(r.status, 200);
    const P = { id: 'string', name: 'string', full: 'string', pos: 'string', grp: 'string', slot: 'number', order: 'number', starter: 'boolean',
      rating: 'number?', faces: 'string?', injury: 'object?', games: ['object'] };
    const PROJ = { id: 'string', grp: 'string', team: 'string', proj: 'number', floor: 'number', ceil: 'number', line: 'object', drivers: 'object', confidence: 'string', actual: 'number?' };
    shape(r.json, { game: { id: 'string', season: 'number', week: 'number', type: 'string', kickoff: 'string', status: 'string', market: MARKET, hasLive: 'boolean', away: TEAM, home: TEAM },
      teams: { BUF: { off: [P], def: [P], st: [{ grp: 'string', id: 'string', name: 'string' }] }, CHI: { off: [P], def: [P] } },
      projections: { BUF: [PROJ], CHI: [PROJ] } });
    for (const p of [...r.json.projections.BUF, ...r.json.projections.CHI]) assert.ok(p.floor <= p.proj && p.proj <= p.ceil, `${p.id} range`);
  });

  test('GET /api/projections', async () => {
    const r = await s.get('/api/projections');
    shape(r.json, { season: 'number', week: 'number', pos: 'string?', weeks: [WEEK], players: [{ id: 'string', name: 'string', team: 'string', grp: 'string',
      game: 'string', opp: 'string', away: 'boolean', proj: 'number', floor: 'number', ceil: 'number', rating: 'number?', marketPct: 'number', matchupPct: 'number', confidence: 'string', actual: 'number?' }] });
  });

  test('GET /api/player', async () => {
    const r = await s.get('/api/player?id=BUF-QB');
    shape(r.json, { season: 'number', week: 'number', player: { id: 'string', name: 'string', pos: 'string', grp: 'string', team: TEAM }, injury: 'object?',
      next: { game: 'string', week: 'number', opp: 'string', away: 'boolean', projection: 'object?' }, games: [{ week: 'number', opp: 'string?', s: 'object', proj: 'number?' }] });
  });

  test('GET /api/live', async () => {
    const r = await s.get(`/api/live?game=${LIVE_GAME}`);
    shape(r.json, { game: { id: 'string', state: 'string', period: 'number?', remaining: 'number?', score: { away: 'number?', home: 'number?' } },
      players: [{ id: 'string?', espnId: 'string?', name: 'string', team: 'string?', grp: 'string?', live: 'object?', ppr: 'number', proj: 'object?', ros: 'number?', pace: 'number?' }],
      source: 'string', updatedAt: 'string' });
    assert.equal(r.headers['cache-control'], 's-maxage=10, stale-while-revalidate=30', 'short edge cache while a game is on');
  });

  test('GET /api/scores and /api/status', async () => {
    shape((await s.get('/api/scores')).json, { games: 'object', updatedAt: 'string' });
    shape((await s.get('/api/status')).json, { lastSync: 'string?', summary: 'object?' });
  });

  test('GET /api/lineup', async () => {
    const LP = { slot: 'string', sleeperId: 'string', id: 'string?', name: 'string', pos: 'string?', team: 'string?', opp: 'string?',
      game: 'object?', proj: 'number?', floor: 'number?', ceil: 'number?', rating: 'number?', injury: 'string?', out: 'boolean', bye: 'boolean',
      locked: 'boolean', live: 'number?' };
    const TEAM_ = { rosterId: 'number', name: 'string', record: 'string', points: 'number?', projectedFinal: 'number', starters: [LP], bench: [LP] };
    const r = await s.get('/api/lineup?league=9001&roster=1');
    assert.equal(r.status, 200);
    shape(r.json, { league: { id: 'string', name: 'string', scoring: { rec: 'number', passTd: 'number', label: 'string' }, slots: ['string'] },
      week: 'number', teams: [{ rosterId: 'number', name: 'string', record: 'string' }], team: TEAM_, opponent: TEAM_,
      totals: { proj: 'number', live: 'number?', projectedFinal: 'number', oppProj: 'number?', winChance: 'number?' },
      alerts: [{ type: 'string', tone: 'string', text: 'string' }] });
    shape((await s.get('/api/lineup?user=testcoach')).json, { season: 'number', user: { id: 'string', name: 'string' },
      leagues: [{ id: 'string', name: 'string', teams: 'number', scoring: 'string' }] });
  });

  test('missing required parameters are 400s with an error message', async () => {
    for (const p of ['/api/match', '/api/live', '/api/player', '/api/lineup']) {
      const r = await s.get(p);
      assert.equal(r.status, 400, p);
      shape(r.json, { error: 'string' });
      assert.equal(r.headers['cache-control'], 'no-store');
    }
  });

  test('unknown ids are 404s', async () => {
    for (const p of ['/api/match?game=1999_01_AAA_BBB', '/api/live?game=nope', '/api/player?id=00-0000000']) {
      assert.equal((await s.get(p)).status, 404, p);
    }
  });

  test('non-numeric week falls back to the current week instead of erroring', async () => {
    for (const w of ['abc', '-1', '', '1e9']) {
      const r = await s.get(`/api/games?week=${w}`);
      assert.equal(r.status, 200, `week=${w}`);
    }
    assert.equal((await s.get('/api/games?week=abc')).json.week, 15);
  });

  test('unknown API routes are 404, and private modules are not routable', async () => {
    assert.equal((await s.get('/api/nope')).status, 404);
    assert.equal((await s.get('/api/_db')).status, 404);
    assert.equal((await s.get('/api/_espn')).status, 404);
  });

  test('static files and the app shell', async () => {
    const css = await s.get('/styles.css');
    assert.equal(css.headers['content-type'], 'text/css');
    const js = await s.get('/app.js');
    assert.equal(js.headers['content-type'], 'text/javascript');
    const deep = await s.get('/some/client/route');
    assert.match(deep.text, /<title>Matchup Board<\/title>/, 'unknown paths fall back to index.html');
  });

  test('responses are fast enough for a phone on game day', async () => {
    for (const p of ['/api/games', `/api/match?game=${LIVE_GAME}`, '/api/projections']) {
      const t = performance.now();
      await s.get(p);
      assert.ok(performance.now() - t < 1500, `${p} took too long`);
    }
  });
});
