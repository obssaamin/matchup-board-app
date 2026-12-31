// Unit tests for the shared helpers in api/_db.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { send, params, team, market, weekList, STATUS_SQL } from '../../api/_db.js';

test('send writes json with a shared cache only for 200s', () => {
  const h = {}; let body;
  const res = { setHeader: (k, v) => { h[k] = v; }, end: (b) => { body = b; } };
  send(res, 200, { a: 1 });
  assert.equal(res.statusCode, 200);
  assert.equal(h['content-type'], 'application/json; charset=utf-8');
  assert.equal(h['cache-control'], 's-maxage=60, stale-while-revalidate=300');
  assert.deepEqual(JSON.parse(body), { a: 1 });
  send(res, 500, { error: 'x' }, 's-maxage=999');
  assert.equal(h['cache-control'], 'no-store');      // errors are never cached at the edge
});

test('params reads the query string of a relative url', () => {
  assert.equal(params({ url: '/api/games?week=10&season=2026' }).get('week'), '10');
  assert.equal(params({ url: '/api/games' }).get('week'), null);
});

test('team picks prefixed columns', () => {
  assert.deepEqual(team({ h_abbr: 'BUF', h_name: 'Buffalo Bills', h_nick: 'Bills', h_color: '#00338D' }, 'h'),
    { abbr: 'BUF', name: 'Buffalo Bills', nick: 'Bills', color: '#00338D' });
});

test('market: positive spread means the home team is favored', () => {
  const m = market({ spread_line: '3.5', total_line: '47.5', h_abbr: 'BUF', a_abbr: 'CHI', home_moneyline: -180, away_moneyline: 150 });
  assert.equal(m.favorite, 'BUF');
  assert.equal(m.line, 'BUF -3.5');
  assert.deepEqual(m.implied, { home: 25.5, away: 22 });
  assert.equal(market({ spread_line: -7, total_line: 40, h_abbr: 'BUF', a_abbr: 'CHI' }).line, 'CHI -7.0');
  assert.equal(market({ spread_line: 0, total_line: 40, h_abbr: 'BUF', a_abbr: 'CHI' }).line, 'Pick');
  assert.equal(market({ spread_line: null, total_line: 40 }), null);
  assert.equal(market({ spread_line: 3 }), null);
});

test('weekList: current week is the first one not done, else the last', async () => {
  const pool = (rows) => ({ query: async (sql, p) => { assert.deepEqual(p, [2026]); return { rows }; } });
  assert.deepEqual((await weekList(pool([{ week: 1, done: true }, { week: 2, done: false }, { week: 3, done: false }]), 2026)).currentWeek, 2);
  assert.deepEqual((await weekList(pool([{ week: 1, done: true }, { week: 2, done: true }]), 2026)).currentWeek, 2);
  assert.equal((await weekList(pool([]), 2026)).currentWeek, null);
});

test('status sql covers final, live and upcoming', () => {
  for (const s of ["'final'", "'live'", "'upcoming'"]) assert.ok(STATUS_SQL.includes(s));
});
