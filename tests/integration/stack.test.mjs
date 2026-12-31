// Integration tests: the API's SQL against the real schema and seeded data (see tests/helpers/seed.mjs).
// These catch what the unit tests' fake database cannot: column names, joins, the status SQL, and the pool.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { useStack, skip } from '../helpers/stack.mjs';
import { LIVE_GAME, UPCOMING_GAME, FINAL_GAME } from '../helpers/seed.mjs';

describe('integration: API over a seeded database', { skip }, () => {
  const s = useStack();

  test('status SQL classifies final, live and upcoming games from the clock and scores', async () => {
    const wk15 = (await s.get('/api/games')).json;
    const st = Object.fromEntries(wk15.games.map((g) => [g.id, g.status]));
    assert.deepEqual(st, { [LIVE_GAME]: 'live', [UPCOMING_GAME]: 'upcoming' });
    const wk14 = (await s.get('/api/games?week=14')).json;
    assert.equal(wk14.games[0].status, 'final');
    assert.deepEqual([wk14.games[0].away.score, wk14.games[0].home.score], [20, 27]);
  });

  test('current week is the first one still being played', async () => {
    const r = (await s.get('/api/games')).json;
    assert.equal(r.season, 2026);
    assert.equal(r.currentWeek, 15);
    assert.deepEqual(r.weeks.map((w) => w.week), [14, 15]);
    assert.deepEqual(r.games.map((g) => g.id), [LIVE_GAME, UPCOMING_GAME], 'ordered by kickoff');
  });

  test('match joins lineups, ratings, players and injuries for both teams', async () => {
    const { game, teams, projections } = (await s.get(`/api/match?game=${LIVE_GAME}`)).json;
    assert.equal(game.hasLive, true);
    for (const t of ['CHI', 'BUF']) {
      assert.equal(teams[t].off.length, 11);
      assert.equal(teams[t].def.length, 11);
      assert.equal(teams[t].formation, '4-3');
      assert.ok(teams[t].off.every((p) => p.rating === null || (p.rating >= 0 && p.rating <= 10)));
      assert.deepEqual(teams[t].st.map((p) => p.grp), ['K', 'DST']);
    }
    assert.equal(teams.BUF.off.find((p) => p.id === 'BUF-QB').full, 'Josh Allen');
    assert.equal(teams.BUF.off.find((p) => p.id === 'BUF-TE').injury.status, 'Questionable');
    assert.ok(!projections.CHI.some((p) => p.id === 'CHI-WR2'), 'Out players are not projected');
    assert.deepEqual(projections.BUF.map((p) => p.proj), [...projections.BUF.map((p) => p.proj)].sort((a, b) => b - a));
  });

  test('finished game shows actual PPR and the last five games', async () => {
    const m = (await s.get(`/api/match?game=${FINAL_GAME}`)).json;
    assert.equal(m.projections.BUF.find((p) => p.id === 'BUF-QB').actual, 31.2);
    assert.equal(m.projections.BUF.find((p) => p.id === 'BUF-TE').actual, 0, 'loaded team, no row = 0 points');
    const live = (await s.get(`/api/match?game=${LIVE_GAME}`)).json;
    const allen = live.teams.BUF.off.find((p) => p.id === 'BUF-QB');
    assert.equal(allen.games[0].week, 14);
    assert.equal(allen.games[0].s.rank, 1, 'best QB of week 14');
  });

  test('projections hub excludes Out players and filters by position', async () => {
    const all = (await s.get('/api/projections')).json;
    assert.ok(all.players.length > 20);
    assert.ok(!all.players.some((p) => p.id === 'CHI-WR2'));
    const wr = (await s.get('/api/projections?pos=WR')).json;
    assert.ok(wr.players.length > 0 && wr.players.every((p) => p.grp === 'WR'));
    const dst = (await s.get('/api/projections?pos=dst')).json;
    assert.deepEqual(new Set(dst.players.map((p) => p.grp)), new Set(['DST']));
    const past = (await s.get('/api/projections?week=14&pos=QB')).json;
    assert.equal(past.players.find((p) => p.id === 'BUF-QB').actual, 31.2);
  });

  test('player page links history, projection and injury', async () => {
    const r = (await s.get('/api/player?id=BUF-TE')).json;
    assert.equal(r.player.name, 'Dalton Kincaid');
    assert.equal(r.injury.status, 'Questionable');
    assert.equal(r.next.game, LIVE_GAME);
    assert.ok(r.next.projection.proj > 0);
    const out = (await s.get('/api/player?id=CHI-WR2')).json;
    assert.equal(out.next.projection, null, 'Out this week: no projection');
  });

  test('live merges the ESPN feed with stored projections', async () => {
    const r = (await s.get(`/api/live?game=${LIVE_GAME}`)).json;
    assert.equal(r.source, 'espn');
    const by = Object.fromEntries(r.players.map((p) => [p.id, p]));
    assert.equal(by['BUF-QB'].ppr, 24.9);
    assert.equal(by['CHI-WR1'].ppr, 21.8, 'matched by ESPN id');
    assert.equal(by['BUF-RB'].ppr, 6.4, 'matched by team and name');
    assert.ok(by['BUF-QB'].pace > by['BUF-QB'].ppr);
    const none = await s.get(`/api/live?game=${UPCOMING_GAME}`);
    assert.equal(none.status, 502);
  });

  test('scores are keyed by our game id', async () => {
    const r = (await s.get('/api/scores')).json;
    assert.deepEqual(Object.keys(r.games), [LIVE_GAME]);
  });

  test('status reports the last successful sync, not the latest failed one', async () => {
    const r = (await s.get('/api/status')).json;
    assert.equal(r.summary.games, 3);
    assert.ok(Date.now() - new Date(r.lastSync) > 90 * 60 * 1000);
  });

  test('one connection per instance still serves a burst of parallel requests', async () => {
    const paths = Array.from({ length: 25 }, (_, i) => ['/api/games', `/api/match?game=${LIVE_GAME}`, '/api/projections', '/api/status', '/api/player?id=BUF-QB'][i % 5]);
    const res = await Promise.all(paths.map((p) => s.get(p)));
    assert.deepEqual(res.map((r) => r.status), paths.map(() => 200));
  });
});

describe('integration: sync output is what the API reads', { skip }, () => {
  const s = useStack();

  test('rows written by sync.py helpers appear in /api/games', async () => {
    // Uses the real sync code path (game_rows + upsert) to write a game, then reads it back through HTTP.
    const py = `
import os, sys, pandas as pd, numpy as np, psycopg2
sys.path.insert(0, 'sync')
import sync as S
sched = pd.DataFrame([{'game_id': '2026_16_MIA_CHI', 'season': 2026, 'week': 16, 'game_type': 'REG', 'gameday': '2027-01-10',
  'gametime': '13:00', 'away_team': 'MIA', 'home_team': 'CHI', 'away_score': np.nan, 'home_score': np.nan, 'stadium': 'Soldier',
  'espn': 4017.0, 'spread_line': 1.5, 'total_line': 40.0, 'home_moneyline': -120.0, 'away_moneyline': 100.0, 'roof': 'outdoors',
  'temp': 20.0, 'wind': 12.0}])
c = psycopg2.connect(os.environ['DATABASE_URL_TEST']); c.autocommit = True
with c.cursor() as cur:
    S.upsert(cur, 'games', S.GAME_COLS, S.game_rows(sched), ['game_id'])
`;
    execFileSync('python3', ['-c', py], { env: process.env, stdio: 'pipe' });
    const r = (await s.get('/api/games?week=16')).json;
    assert.equal(r.games.length, 1);
    const g = r.games[0];
    assert.equal(g.id, '2026_16_MIA_CHI');
    assert.equal(g.kickoff, '2027-01-10T18:00:00.000Z');       // 1 PM Eastern
    assert.equal(g.market.line, 'CHI -1.5');
    assert.equal(g.market.wind, 12);
  });

  test('applying the schema to a live database keeps the data', async () => {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await c.connect();
    const before = (await c.query('select count(*)::int as n from projections')).rows[0].n;
    const fs = await import('node:fs');
    await c.query(fs.readFileSync(new URL('../../db/schema.sql', import.meta.url), 'utf8'));
    assert.equal((await c.query('select count(*)::int as n from projections')).rows[0].n, before);
    await c.end();
  });
});
