// Integration tests for /api/lineup: the real SQL and the seeded Sleeper mapping, with Sleeper mocked server-side.
// League 9001 scores half-PPR, so receivers' projections are lower than the full-PPR numbers stored for them.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { useStack, skip } from '../helpers/stack.mjs';
import { LIVE_GAME, UPCOMING_GAME } from '../helpers/seed.mjs';

describe('integration: Sleeper lineup', { skip }, () => {
  const s = useStack();
  let L;
  const get = async () => (L ||= (await s.get('/api/lineup?league=9001&roster=1')).json);
  const starter = async (slot, i = 0) => (await get()).team.starters.filter((p) => p.slot === slot)[i];
  const bench = async (name) => (await get()).team.bench.find((p) => p.name === name);

  test('a username finds that season\'s leagues', async () => {
    const r = await s.get('/api/lineup?user=testcoach');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.leagues, [{ id: '9001', name: 'Test League', teams: 3, status: 'in_season', scoring: 'Half PPR' }]);
    assert.equal((await s.get('/api/lineup?user=nobody')).status, 404);
  });

  test('a league without a roster lists its teams to pick from', async () => {
    const r = (await s.get('/api/lineup?league=9001')).json;
    assert.deepEqual(r.teams.map((t) => [t.rosterId, t.name, t.record]), [[1, "Coach's Corner", '9-5'], [2, 'Rival', '8-6'], [3, 'Basement', '2-12']]);
    assert.equal(r.team, undefined);
    assert.deepEqual(r.league.scoring, { rec: 0.5, passTd: 4, label: 'Half PPR' });
    assert.equal(r.week, 15);
  });

  test('starters follow the league\'s slots, with our projection in its scoring', async () => {
    const r = await get();
    assert.deepEqual(r.team.starters.map((p) => p.slot), ['QB', 'RB', 'RB', 'WR', 'WR', 'TE', 'FLEX', 'K', 'DEF']);
    const qb = await starter('QB');
    assert.deepEqual([qb.id, qb.name, qb.proj, qb.live, qb.locked, qb.game.id, qb.opp, qb.away], ['BUF-QB', 'Josh Allen', 22, 24.9, true, LIVE_GAME, 'CHI', false]);
    const wr2 = await starter('WR', 1);
    assert.equal(wr2.name, 'NE WR2');
    assert.equal(wr2.proj, 6.5, 'stored 9.0 full PPR with 5 catches -> 6.5 half PPR');
    assert.equal(wr2.locked, false);
    assert.equal(wr2.game.id, UPCOMING_GAME);
    assert.equal(wr2.rating, 5.5);
  });

  test('defenses, players we have no data for, and bye weeks', async () => {
    const dst = await starter('DEF');
    assert.deepEqual([dst.name, dst.proj, dst.id, dst.opp], ['MIA D/ST', 6, null, 'NE']);
    const te = await starter('TE');
    assert.deepEqual([te.name, te.team, te.proj, te.bye, te.id], ['Travis Kelce', 'KC', null, true, null]);
    assert.equal((await get()).team.bench.find((p) => p.sleeperId === '99999').name, 'Unknown player');
  });

  test('injuries come from our synced report first, Sleeper second', async () => {
    const rb = await starter('RB', 1);
    assert.deepEqual([rb.name, rb.injury, rb.out], ['NE RB', 'Out', true]);                   // Sleeper only
    const chi = await bench('CHI WR2');
    assert.deepEqual([chi.injury, chi.out], ['Out', true]);                                     // our report (Sleeper has none)
    const kincaid = await bench('Dalton Kincaid');
    assert.deepEqual([kincaid.injury, kincaid.out], ['Questionable', false]);
  });

  test('the bench is sorted by projection', async () => {
    const pts = (await get()).team.bench.map((p) => p.proj ?? -1);
    assert.deepEqual(pts, [...pts].sort((a, b) => b - a));
    assert.equal((await get()).team.bench[0].name, 'Tyreek Hill');
  });

  test('alerts: Out and bye starters, then the best move', async () => {
    const a = (await get()).alerts;
    assert.deepEqual(a.map((x) => x.type), ['out', 'bye', 'swap']);
    assert.equal(a[2].text, 'Start Tyreek Hill over NE WR2 (+5.0 projected).');
  });

  test('the opponent, live points from Sleeper, and the totals', async () => {
    const r = await get();
    assert.equal(r.opponent.name, 'Rival');
    assert.equal(r.opponent.starters.length, 9);
    assert.equal(r.team.points, 31.3);
    assert.equal(r.totals.proj, 77, 'starters\' projections, Out players count zero');
    assert.equal(r.totals.live, 31.3);
    assert.ok(r.totals.winChance >= 1 && r.totals.winChance <= 99);
    assert.ok(r.totals.projectedFinal > 0 && r.totals.oppProjectedFinal > 0);
  });

  test('a game in play keeps the edge cache short', async () => {
    assert.equal((await s.get('/api/lineup?league=9001&roster=1')).headers['cache-control'], 's-maxage=30, stale-while-revalidate=60');
  });

  test('a team with no matchup this week has no opponent', async () => {
    const r = (await s.get('/api/lineup?league=9001&roster=3')).json;
    assert.equal(r.opponent, null);
    assert.equal(r.totals.winChance, null);
    assert.deepEqual(r.alerts.map((a) => a.type), new Array(9).fill('empty'));
  });

  test('unknown league or team', async () => {
    assert.equal((await s.get('/api/lineup?league=123')).status, 404);
    assert.equal((await s.get('/api/lineup?league=9001&roster=9')).status, 404);
  });

  // keep last: drops the table the tests above use
  test('before the first sync after the upgrade, the lineup explains instead of failing', async () => {
    const pg = (await import('pg')).default;
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await c.connect();
    await c.query('drop table sleeper_players');
    await c.end();
    const r = await s.get('/api/lineup?league=9001&roster=1');
    assert.equal(r.status, 503);
    assert.match(r.json.error, /^Sleeper player data isn't loaded yet\./);
    assert.equal((await s.get('/api/lineup?league=9001')).status, 200, 'the team list still loads');
  });
});
