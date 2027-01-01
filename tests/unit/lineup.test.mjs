// Unit tests for the Lineup tab's logic (api/_lineup.js) and the /api/lineup handler's validation and errors.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scoringOf, leaguePoints, eligible, slotsOf, suggestSwaps, winChance, record, alertsFor } from '../../api/_lineup.js';
import { fakeDb, restoreDb, fakeEspn as fakeFetch, restoreFetch, call, fetched } from '../helpers/fakes.mjs';

const lineup = (await import('../../api/lineup.js')).default;
test.afterEach(() => { restoreDb(); restoreFetch(); });

// ---- league scoring -----------------------------------------------------------------------------
test('scoring: labels and defaults', () => {
  assert.deepEqual(scoringOf({ rec: 1, pass_td: 4 }), { rec: 1, passTd: 4, label: 'PPR' });
  assert.deepEqual(scoringOf({ rec: 0.5, pass_td: 6 }), { rec: 0.5, passTd: 6, label: 'Half PPR' });
  assert.deepEqual(scoringOf({ rec: 0 }), { rec: 0, passTd: 4, label: 'Standard' });
  assert.deepEqual(scoringOf(undefined), { rec: 1, passTd: 4, label: 'PPR' });
  assert.equal(scoringOf({ rec: 0.75 }).label, '0.75 PPR');
});

test('scoring: full-PPR projections move to the league\'s rules', () => {
  const half6 = scoringOf({ rec: 0.5, pass_td: 6 });
  assert.equal(leaguePoints(20, { rec: 5, ptd: 2 }, 'WR', half6), 21.5);      // -2.5 for catches, +4 for pass TDs
  assert.equal(leaguePoints(20, { rec: 5 }, 'WR', scoringOf({ rec: 1 })), 20);
  assert.equal(leaguePoints(8, { fg_pts: 6 }, 'K', half6), 8);                // kickers and D/ST use their own scoring
  assert.equal(leaguePoints(1, { rec: 4 }, 'WR', scoringOf({ rec: 0 })), 0);   // never below zero
  assert.equal(leaguePoints(null, {}, 'WR', half6), null);
});

// ---- slots --------------------------------------------------------------------------------------
test('slots: bench, IR and taxi are not starting slots', () => {
  assert.deepEqual(slotsOf(['QB', 'RB', 'WR', 'FLEX', 'BN', 'BN', 'IR', 'TAXI']), ['QB', 'RB', 'WR', 'FLEX']);
  assert.deepEqual(slotsOf(undefined), []);
});

test('slots: who can play where', () => {
  for (const [slot, pos, ok] of [['QB', 'QB', true], ['RB', 'WR', false], ['FLEX', 'TE', true], ['FLEX', 'QB', false],
    ['SUPER_FLEX', 'QB', true], ['REC_FLEX', 'RB', false], ['REC_FLEX', 'TE', true], ['WRRB_FLEX', 'TE', false],
    ['WRRB_FLEX', 'RB', true], ['DEF', 'DEF', true], ['K', 'K', true], ['DL', 'DL', false]]) {
    assert.equal(eligible(slot, pos), ok, `${pos} in ${slot}`);
  }
});

// ---- suggestions --------------------------------------------------------------------------------
const P = (o) => ({ locked: false, out: false, proj: 10, ...o });

test('swaps: the set of moves that adds the most points, each bench player used once', () => {
  const starters = [P({ slot: 'WR', name: 'W1', pos: 'WR', proj: 8 }), P({ slot: 'FLEX', name: 'T1', pos: 'TE', proj: 6 }), P({ slot: 'RB', name: 'R1', pos: 'RB', proj: 14 })];
  const bench = [P({ name: 'W2', pos: 'WR', proj: 13 }), P({ name: 'R2', pos: 'RB', proj: 11 })];
  const swaps = suggestSwaps(starters, bench);
  // W2 over T1 alone is +7, but W2 over W1 and R2 over T1 together are +10
  assert.deepEqual(swaps.map((s) => [s.start.name, s.sit.name, s.gain]), [['W2', 'W1', 5], ['R2', 'T1', 5]]);
});

test('swaps: nothing locked, out or too close is suggested', () => {
  const starters = [P({ slot: 'WR', name: 'W1', pos: 'WR', proj: 8 })];
  assert.deepEqual(suggestSwaps(starters, [P({ name: 'B', pos: 'WR', proj: 20, locked: true })]), []);
  assert.deepEqual(suggestSwaps(starters, [P({ name: 'B', pos: 'WR', proj: 20, out: true })]), []);
  assert.deepEqual(suggestSwaps(starters, [P({ name: 'B', pos: 'WR', proj: 9 })]), []);       // under the threshold
  assert.deepEqual(suggestSwaps([P({ ...starters[0], locked: true })], [P({ name: 'B', pos: 'WR', proj: 20 })]), []);
});

test('swaps: an Out starter is replaced even by a modest bench player', () => {
  const swaps = suggestSwaps([P({ slot: 'RB', name: 'Hurt', pos: 'RB', proj: 15, out: true })], [P({ name: 'Backup', pos: 'RB', proj: 4 })]);
  assert.equal(swaps.length, 1);
  assert.equal(swaps[0].start.name, 'Backup');
});

// ---- totals -------------------------------------------------------------------------------------
test('win chance: even at a tie, favors the higher projection, stays between 1 and 99', () => {
  assert.equal(winChance(100, 10, 100, 10), 50);
  assert.ok(winChance(110, 10, 100, 10) > 70);
  assert.ok(winChance(100, 10, 110, 10) < 30);
  assert.equal(winChance(200, 1, 0, 1), 99);
  assert.equal(winChance(0, 1, 200, 1), 1);
  assert.equal(winChance(100, 0, 90, 0), 99);
});

test('record', () => {
  assert.equal(record({ wins: 9, losses: 5, ties: 0 }), '9-5');
  assert.equal(record({ wins: 9, losses: 4, ties: 1 }), '9-4-1');
  assert.equal(record({}), '0-0');
});

test('alerts: out, questionable, bye and empty starters, then swaps', () => {
  const starters = [P({ slot: 'RB', name: 'Hurt', pos: 'RB', out: true, injury: 'Out' }), P({ slot: 'TE', name: 'Iffy', pos: 'TE', injury: 'Questionable' }),
    P({ slot: 'WR', name: 'Rest', pos: 'WR', bye: true, proj: null }), { slot: 'FLEX', empty: true }];
  const a = alertsFor(starters, [P({ name: 'Backup', pos: 'RB', proj: 6 })]);
  assert.deepEqual(a.map((x) => x.type), ['out', 'bye', 'empty', 'questionable', 'swap']);
  assert.match(a.find((x) => x.type === 'swap').text, /^Start Backup over Hurt/);
  assert.equal(a.find((x) => x.type === 'out').tone, 'bad');
});

// ---- handler: validation and errors -------------------------------------------------------------
const SEASON = [/select max\(season\)/, [{ s: 2026 }]];

test('lineup: needs a user or a league, and checks their format', async () => {
  fakeDb([SEASON]);
  assert.equal((await call(lineup, '/api/lineup')).status, 400);
  for (const bad of ['a b', '%00', 'x'.repeat(41), '../x']) assert.equal((await call(lineup, `/api/lineup?user=${bad}`)).status, 400, bad);
  for (const bad of ['abc', '1;drop', '9'.repeat(30)]) assert.equal((await call(lineup, `/api/lineup?league=${bad}`)).status, 400, bad);
  assert.equal((await call(lineup, '/api/lineup?league=123&roster=x')).status, 400);
  assert.equal(fetched.length, 0, 'nothing reaches Sleeper when the input is bad');
});

test('lineup: an unknown Sleeper user is a 404 with a readable message', async () => {
  fakeDb([SEASON]);
  fakeFetch(() => null);                              // Sleeper answers 200 with a null body for unknown users
  const r = await call(lineup, '/api/lineup?user=nobody_here');
  assert.equal(r.status, 404);
  assert.equal(r.json.error, 'No Sleeper user named nobody_here.');
  assert.ok(fetched[0].startsWith('https://api.sleeper.app/v1/user/nobody_here'));
});

test('lineup: user lookup lists that season\'s leagues', async () => {
  fakeDb([SEASON]);
  fakeFetch((url) => (url.endsWith('/user/coach') ? { user_id: '111', display_name: 'Coach', avatar: 'abc' }
    : url.endsWith('/user/111/leagues/nfl/2026') ? [{ league_id: '9001', name: 'Test League', total_rosters: 10, status: 'in_season', scoring_settings: { rec: 0.5 } }] : 404));
  const r = await call(lineup, '/api/lineup?user=coach');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { season: 2026, user: { id: '111', name: 'Coach', avatar: 'abc' },
    leagues: [{ id: '9001', name: 'Test League', teams: 10, status: 'in_season', scoring: 'Half PPR' }] });
  assert.equal(r.headers['cache-control'], 's-maxage=300, stale-while-revalidate=600');
});

test('lineup: an unknown league is a 404; Sleeper being down is a 502', async () => {
  fakeDb([SEASON, [/group by week/, [{ week: 15, done: false }]]]);
  fakeFetch(() => null);
  assert.equal((await call(lineup, '/api/lineup?league=123')).status, 404);
  fakeFetch(() => 503);
  const r = await call(lineup, '/api/lineup?league=123');
  assert.equal(r.status, 502);
  assert.match(r.json.error, /Sleeper/);
  assert.equal(r.headers['cache-control'], 'no-store');
});

// ---- handler: Sleeper player data not loaded yet (the sync has not run since the table was added) ---------------
const SLEEPER_OK = (url) => (url.endsWith('/league/9001') ? { league_id: '9001', name: 'L', roster_positions: ['QB', 'BN'], scoring_settings: {} }
  : url.endsWith('/rosters') ? [{ roster_id: 1, owner_id: '1', starters: ['10'], players: ['10', '11'], settings: {} }]
    : url.endsWith('/users') ? [] : url.includes('/matchups/') ? [] : 404);
const WEEKS15 = [/group by week/, [{ week: 15, done: false }]];

test('lineup: a missing sleeper_players table is a 503 that says what to do', async () => {
  const missing = Object.assign(new Error('relation "sleeper_players" does not exist'), { code: '42P01' });
  fakeDb([SEASON, WEEKS15, [/from sleeper_players/, missing]]);
  fakeFetch(SLEEPER_OK);
  const r = await call(lineup, '/api/lineup?league=9001&roster=1');
  assert.equal(r.status, 503);
  assert.match(r.json.error, /^Sleeper player data isn't loaded yet\./);
  assert.doesNotMatch(r.json.error, /relation|sleeper_players/, 'no database details');
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('lineup: an empty sleeper_players table gives the same message', async () => {
  fakeDb([SEASON, WEEKS15, [/select exists/, [{ any: false }]], [/from sleeper_players/, []]]);
  fakeFetch(SLEEPER_OK);
  const r = await call(lineup, '/api/lineup?league=9001&roster=1');
  assert.equal(r.status, 503);
  assert.match(r.json.error, /^Sleeper player data isn't loaded yet\./);
});

test('lineup: picking a team still works without the table (it needs no player data)', async () => {
  fakeDb([SEASON, WEEKS15]);
  fakeFetch(SLEEPER_OK);
  assert.equal((await call(lineup, '/api/lineup?league=9001')).status, 200);
});
