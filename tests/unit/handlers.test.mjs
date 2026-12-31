// Unit tests for every API handler, with a scripted database and a fake ESPN (see tests/helpers/fakes.mjs).
// They pin down validation, status codes, cache headers and the response shape the frontend relies on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb, restoreDb, fakeEspn, restoreFetch, call, calls, fetched, quiet } from '../helpers/fakes.mjs';

const games = (await import('../../api/games.js')).default;
const match = (await import('../../api/match.js')).default;
const live = (await import('../../api/live.js')).default;
const scores = (await import('../../api/scores.js')).default;
const status = (await import('../../api/status.js')).default;
const projections = (await import('../../api/projections.js')).default;
const player = (await import('../../api/player.js')).default;

test.afterEach(() => { restoreDb(); restoreFetch(); });

const SEASON = [/select max\(season\)/, [{ s: 2026 }]];
const WEEKS = [/group by week order by week/, [{ week: 14, type: 'REG', first: '2026-12-10', last: '2026-12-15', done: true },
  { week: 15, type: 'REG', first: '2026-12-17', last: '2026-12-22', done: false }]];
const teamCols = { a_abbr: 'CHI', a_name: 'Chicago Bears', a_nick: 'Bears', a_color: '#0B162A', h_abbr: 'BUF', h_name: 'Buffalo Bills', h_nick: 'Bills', h_color: '#00338D' };
const GAME = { game_id: '2026_15_CHI_BUF', season: 2026, week: 15, game_type: 'REG', kickoff: '2026-12-20T18:00:00Z', away_team: 'CHI', home_team: 'BUF',
  away_score: null, home_score: null, stadium: 'Highmark', espn_id: '401', spread_line: '3.5', total_line: '47.5', status: 'upcoming', ...teamCols };

// ---- /api/games ---------------------------------------------------------------------------------
test('games: empty database returns an empty, well-formed payload', async () => {
  fakeDb([[/select max\(season\)/, [{ s: null }]]]);
  const r = await call(games, '/api/games');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { season: null, week: null, currentWeek: null, weeks: [], games: [] });
});

test('games: defaults to the current week and shapes each game', async () => {
  fakeDb([SEASON, WEEKS, [/from games g\s+join teams a/, (sql, p) => { assert.deepEqual(p, [2026, 15]); return [GAME]; }]]);
  const r = await call(games, '/api/games');
  assert.equal(r.status, 200);
  assert.equal(r.json.week, 15);
  assert.equal(r.json.currentWeek, 15);
  assert.equal(r.json.weeks.length, 2);
  assert.ok(!('done' in r.json.weeks[0]), 'internal week fields are not exposed');
  const g = r.json.games[0];
  assert.equal(g.id, '2026_15_CHI_BUF');
  assert.deepEqual(g.home, { abbr: 'BUF', name: 'Buffalo Bills', nick: 'Bills', color: '#00338D', score: null });
  assert.equal(g.market.line, 'BUF -3.5');
  assert.equal(r.headers['cache-control'], 's-maxage=60, stale-while-revalidate=300');
});

test('games: week and season come from the query string as integers', async () => {
  fakeDb([WEEKS, [/from games g\s+join teams a/, (sql, p) => { assert.deepEqual(p, [2025, 3]); return []; }]]);
  const r = await call(games, '/api/games?week=3&season=2025');
  assert.equal(r.json.week, 3);
  assert.ok(!calls.some((c) => /max\(season\)/.test(c.sql)), 'given season skips the lookup');
});

test('games: database failure is a 500 that is not cached', async (t) => {
  quiet(t);
  fakeDb([[/./, new Error('connection refused')]]);
  const r = await call(games, '/api/games');
  assert.equal(r.status, 500);
  assert.equal(r.headers['cache-control'], 'no-store');
});

// ---- /api/match ---------------------------------------------------------------------------------
test('match: requires a game and 404s an unknown one', async () => {
  fakeDb([[/where g\.game_id = \$1/, []]]);
  assert.equal((await call(match, '/api/match')).status, 400);
  const r = await call(match, '/api/match?game=nope');
  assert.equal(r.status, 404);
  assert.deepEqual(r.json, { error: 'game not found' });
});

test('match: builds both teams with ratings, injuries, special teams and projections', async () => {
  const lineup = [
    { team: 'BUF', side: 'off', pos_abb: 'QB', pos_slot: 1, grp: 'QB', formation: '3WR 1TE', sort_order: 1, starter: true, player_id: 'qb', full_name: 'Josh Allen', last_name: 'Allen', photo: null, rating: '4.2', faces_player_id: 'de' },
    { team: 'CHI', side: 'def', pos_abb: 'LDE', pos_slot: 1, grp: 'DL', formation: '4-3', sort_order: 1, starter: true, player_id: 'de', full_name: 'Montez Sweat', last_name: 'Sweat', photo: null, rating: null, faces_player_id: null },
    { team: 'XXX', side: 'off', pos_abb: 'QB', pos_slot: 1, grp: 'QB', formation: null, sort_order: 1, starter: true, player_id: 'stray', full_name: 'x', last_name: 'x', photo: null, rating: null, faces_player_id: null },
  ];
  const proj = [{ player_id: 'qb', team: 'BUF', grp: 'QB', proj_ppr: '22.4', floor_ppr: '15.0', ceil_ppr: '29.9', proj: {}, drivers: { base: 21 }, confidence: 'high', availability: null, full_name: 'Josh Allen', last_name: 'Allen', photo: null, actual_ppr: null },
    { player_id: 'k1', team: 'BUF', grp: 'K', proj_ppr: '8.1', floor_ppr: '4.1', ceil_ppr: '11.8', proj: {}, drivers: {}, confidence: 'high', availability: null, full_name: 'Tyler Bass', last_name: 'Bass', photo: null, actual_ppr: null }];
  fakeDb([
    [/select g\.\*,/, [GAME]],
    [/from lineups l/, lineup],
    [/from projections pr/, proj],
    [/pg\.grp = 'K'/, [{ player_id: 'k2', full_name: 'Cairo Santos', last_name: 'Santos', photo: null }]],
    [/row_number\(\) over/, [{ player_id: 'qb', week: 14, opponent: 'NE', is_away: false, stats: { ppr: 30 } }]],
    [/from injuries where season/, [{ player_id: 'de', status: 'Questionable', detail: 'Knee' }]],
    [/rank\(\) over/, [{ player_id: 'qb', week: 14, rank: '1' }]],
  ]);
  const r = await call(match, '/api/match?game=2026_15_CHI_BUF');
  assert.equal(r.status, 200);
  const { game, teams, projections: pj } = r.json;
  assert.equal(game.hasLive, true);
  assert.deepEqual(Object.keys(teams).sort(), ['BUF', 'CHI']);           // the stray team is ignored
  assert.equal(teams.BUF.off[0].rating, 4.2);
  assert.equal(teams.BUF.off[0].games[0].s.rank, 1);                   // QB weekly rank is attached
  assert.equal(teams.CHI.def[0].injury.status, 'Questionable');
  assert.equal(teams.CHI.formation, '4-3');
  assert.deepEqual(teams.BUF.st.map((p) => p.id), ['k1', 'DST:BUF']);  // projected kicker wins
  assert.deepEqual(teams.CHI.st.map((p) => p.id), ['k2', 'DST:CHI']);  // otherwise the latest kicker
  assert.equal(pj.BUF[0].proj, 22.4);
  assert.equal(pj.BUF[0].actual, null);                                // game is not final
});

// ---- /api/live ----------------------------------------------------------------------------------
const athlete = (id, name, stats) => ({ athlete: { id, displayName: name }, stats });
const SUMMARY = {
  header: { competitions: [{ status: { clock: 261, displayClock: '4:21', period: 3, type: { state: 'in', detail: '4:21 - 3rd' } },
    competitors: [{ homeAway: 'home', score: '17', team: { id: '2', abbreviation: 'BUF' } }, { homeAway: 'away', score: '21', team: { id: '3', abbreviation: 'CHI' } }] }] },
  boxscore: { players: [
    { team: { id: '2' }, statistics: [
      { name: 'passing', labels: ['C/ATT', 'YDS', 'TD', 'INT'], athletes: [athlete('3918298', 'Josh Allen', ['18/27', '245', '2', '1'])] },
      { name: 'rushing', labels: ['CAR', 'YDS', 'TD'], athletes: [athlete('3918298', 'Josh Allen', ['5', '31', '1']), athlete('555', 'James Cook II', ['12', '64', '0'])] },
      { name: 'defensive', labels: ['TOT'], athletes: [athlete('999', 'Some Linebacker', ['7'])] },
    ] },
    { team: { id: '3' }, statistics: [{ name: 'receiving', labels: ['REC', 'YDS', 'TD', 'TGTS'], athletes: [athlete('777', 'Unknown Rookie', ['2', '30', '0', '3'])] }] },
  ] },
};
const LIVE_GAME = [/from games g where g\.game_id = \$1/, [{ ...GAME, status: 'live' }]];
const LIVE_PROJ = [/from projections pr/, [
  { player_id: 'allen', team: 'BUF', grp: 'QB', proj_ppr: '22.0', floor_ppr: '15', ceil_ppr: '29', proj: {}, full_name: 'Josh Allen', espn_id: '3918298', final_ppr: null },
  { player_id: 'cook', team: 'BUF', grp: 'RB', proj_ppr: '14.0', floor_ppr: '8', ceil_ppr: '20', proj: {}, full_name: 'James Cook', espn_id: null, final_ppr: null },
  { player_id: 'shakir', team: 'BUF', grp: 'WR', proj_ppr: '9.0', floor_ppr: '4', ceil_ppr: '14', proj: {}, full_name: 'Khalil Shakir', espn_id: null, final_ppr: null },
]];
const ESPN_IDS = [/where espn_id = any\(\$1\)/, [{ player_id: 'allen', full_name: 'Josh Allen', position: 'QB', espn_id: '3918298' }]];

test('live: requires a game and 404s an unknown one', async () => {
  fakeDb([[/from games g where/, []]]);
  assert.equal((await call(live, '/api/live')).status, 400);
  assert.equal((await call(live, '/api/live?game=x')).status, 404);
});

test('live: matches by ESPN id, then by team and name, and projects the rest of the game', async () => {
  fakeDb([LIVE_GAME, LIVE_PROJ, ESPN_IDS]);
  fakeEspn(() => SUMMARY);
  const r = await call(live, '/api/live?game=2026_15_CHI_BUF');
  assert.equal(r.status, 200);
  assert.ok(fetched[0].includes('/summary?event=401'));
  assert.equal(r.json.source, 'espn');
  assert.deepEqual(r.json.game.score, { away: 21, home: 17 });
  assert.equal(r.json.game.remaining, 900 + 261);
  assert.equal(r.headers['cache-control'], 's-maxage=10, stale-while-revalidate=30');
  const by = Object.fromEntries(r.json.players.map((p) => [p.id ?? `espn:${p.espnId}`, p]));
  assert.equal(by.allen.ppr, 24.9);
  assert.equal(by.allen.ros, 7.1);                // 22 * 1161/3600
  assert.equal(by.allen.pace, 32);
  assert.equal(by.cook.ppr, 6.4);                 // "James Cook II" matched to "James Cook" on BUF
  assert.equal(by.shakir.ppr, 0);                 // projected but no stats yet
  assert.equal(by['espn:777'].team, 'CHI');       // unknown player still shown, on the right team
  assert.equal(by['espn:999'], undefined);        // defenders are not fantasy players
  assert.deepEqual(r.json.players.map((p) => p.ppr), [...r.json.players.map((p) => p.ppr)].sort((a, b) => b - a));
});

test('live: a finished game falls back to nflverse when ESPN is down', async () => {
  const proj = LIVE_PROJ[1].map((p) => ({ ...p, final_ppr: p.player_id === 'cook' ? '18.5' : '3.0' }));
  fakeDb([[/from games g where/, [{ ...GAME, status: 'final', away_score: 20, home_score: 27 }]], [/from projections pr/, proj]]);
  fakeEspn(() => 503);
  const r = await call(live, '/api/live?game=2026_15_CHI_BUF');
  assert.equal(r.status, 200);
  assert.equal(r.json.source, 'nflverse');
  assert.equal(r.json.players[0].id, 'cook');
  assert.deepEqual(r.json.game.score, { away: 20, home: 27 });
});

test('live: an upcoming game with no feed is a 502 with a readable message', async () => {
  fakeDb([[/from games g where/, [{ ...GAME, espn_id: null }]], LIVE_PROJ]);
  const r = await call(live, '/api/live?game=2026_15_CHI_BUF');
  assert.equal(r.status, 502);
  assert.match(r.json.error, /unavailable/);
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('live: ESPN is tried on the backup host before giving up', async () => {
  fakeDb([LIVE_GAME, LIVE_PROJ, ESPN_IDS]);
  fakeEspn((url) => (url.startsWith('https://site.api.espn.com') ? new Error('timeout') : SUMMARY));
  const r = await call(live, '/api/live?game=2026_15_CHI_BUF');
  assert.equal(r.status, 200);
  assert.equal(fetched.length, 2);
});

// ---- /api/scores --------------------------------------------------------------------------------
test('scores: keyed by our game id, unknown ESPN games dropped, short cache while live', async () => {
  fakeDb([[/select game_id, espn_id from games/, [{ game_id: '2026_15_CHI_BUF', espn_id: '401' }]]]);
  fakeEspn(() => ({ events: [
    { id: '401', status: { period: 2, displayClock: '1:00', type: { state: 'in' } }, competitions: [{ competitors: [{ homeAway: 'home', score: '7', team: { abbreviation: 'BUF' } }, { homeAway: 'away', score: '3', team: { abbreviation: 'CHI' } }] }] },
    { id: '999', status: { type: { state: 'pre' } }, competitions: [{}] },
  ] }));
  const r = await call(scores, '/api/scores');
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json.games), ['2026_15_CHI_BUF']);
  assert.equal(r.json.games['2026_15_CHI_BUF'].home, 7);
  assert.equal(r.headers['cache-control'], 's-maxage=15, stale-while-revalidate=30');
});

test('scores: no events skips the database; ESPN down is a 502', async () => {
  fakeDb([]);
  fakeEspn(() => ({ events: [] }));
  assert.deepEqual((await call(scores, '/api/scores')).json, { games: {} });
  assert.equal(calls.length, 0);
  fakeEspn(() => 500);
  assert.equal((await call(scores, '/api/scores')).status, 502);
});

// ---- /api/status --------------------------------------------------------------------------------
test('status: last successful sync, or nulls before the first one', async () => {
  fakeDb([[/from sync_runs where ok/, [{ finished_at: '2026-12-31T09:01:00Z', summary: { games: 272 } }]]]);
  assert.deepEqual((await call(status, '/api/status')).json, { lastSync: '2026-12-31T09:01:00Z', summary: { games: 272 } });
  fakeDb([[/from sync_runs/, []]]);
  assert.deepEqual((await call(status, '/api/status')).json, { lastSync: null, summary: null });
});

// ---- /api/projections ---------------------------------------------------------------------------
const PROJ_ROW = { player_id: 'allen', team: 'BUF', grp: 'QB', proj_ppr: '22.0', floor_ppr: '15', ceil_ppr: '29', drivers: { rating: 4.1, market_pct: 3.2, matchup_pct: -1 },
  confidence: 'high', availability: null, game_id: '2026_15_CHI_BUF', kickoff: GAME.kickoff, away_team: 'CHI', home_team: 'BUF', status: 'final', full_name: 'Josh Allen', actual_ppr: '31.2' };

test('projections: a valid position is a bound parameter', async () => {
  fakeDb([SEASON, WEEKS, [/from projections pr\s+join games g/, (sql, p) => { assert.match(sql, /pr\.grp = \$3/); assert.deepEqual(p, [2026, 15, 'QB']); return [PROJ_ROW]; }]]);
  const r = await call(projections, '/api/projections?pos=qb');
  assert.equal(r.json.pos, 'QB');
  assert.deepEqual(r.json.players[0], { id: 'allen', name: 'Josh Allen', team: 'BUF', grp: 'QB', game: '2026_15_CHI_BUF', kickoff: GAME.kickoff, status: 'final',
    opp: 'CHI', away: false, proj: 22, floor: 15, ceil: 29, rating: 4.1, marketPct: 3.2, matchupPct: -1, confidence: 'high', availability: null, actual: 31.2 });
});

test('projections: an unknown position is ignored, never put in the SQL', async () => {
  fakeDb([SEASON, WEEKS, [/from projections pr\s+join games g/, (sql, p) => { assert.doesNotMatch(sql, /\$3|DROP/i); assert.equal(p.length, 2); return []; }]]);
  const r = await call(projections, "/api/projections?pos=QB'%3B%20DROP%20TABLE%20games%3B--");
  assert.equal(r.status, 200);
  assert.equal(r.json.pos, null);
});

// ---- /api/player --------------------------------------------------------------------------------
test('player: requires an id, 404s an unknown one', async () => {
  fakeDb([SEASON, [/from players p left join teams/, []]]);
  assert.equal((await call(player, '/api/player')).status, 400);
  assert.equal((await call(player, '/api/player?id=00-0000000')).status, 404);
});

test('player: an Out designation hides the projection for that week', async () => {
  fakeDb([SEASON,
    [/from players p left join teams/, [{ player_id: 'p1', full_name: 'Josh Allen', position: 'QB', team: 'BUF', jersey_number: 17, photo: null, t_abbr: 'BUF', t_name: 'Buffalo Bills', t_nick: 'Bills', t_color: '#00338D' }]],
    WEEKS,
    [/from player_games pg\s+left join games g/, [{ week: 14, team: 'BUF', opponent: 'NE', is_away: false, grp: 'QB', stats: { ppr: 20 }, proj_ppr: '19.5' }]],
    [/from games g\s+left join projections pr/, [{ game_id: '2026_15_CHI_BUF', week: 15, kickoff: GAME.kickoff, home_team: 'BUF', away_team: 'CHI', grp: 'QB', proj_ppr: '22', floor_ppr: '15', ceil_ppr: '29', proj: {}, drivers: {}, confidence: 'high', availability: null }]],
    [/from injuries where player_id/, [{ week: 15, status: 'Out', detail: 'Hand' }]]]);
  const r = await call(player, '/api/player?id=p1');
  assert.equal(r.status, 200);
  assert.equal(r.json.next.opp, 'CHI');
  assert.equal(r.json.next.away, false);
  assert.equal(r.json.next.projection, null);
  assert.equal(r.json.games[0].proj, 19.5);
  assert.equal(r.json.player.team.abbr, 'BUF');
});
