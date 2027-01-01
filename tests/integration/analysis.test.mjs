// /api/match extras for the game page: jersey numbers, and what each defense has allowed to each role lately.
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { useStack, skip } from '../helpers/stack.mjs';
import { testUrl, LIVE_GAME } from '../helpers/seed.mjs';

describe('integration: jersey numbers and defense history', { skip }, () => {
  const s = useStack();
  let body;
  before(async () => {
    if (skip) return;
    const c = new pg.Client({ connectionString: testUrl() });
    await c.connect();
    // A second finished week against BUF, so there is more than one game to average. NE's QB and RB have week 14 lines.
    await c.query(`insert into games (game_id, season, week, game_type, kickoff, away_team, home_team, away_score, home_score)
                   values ('2026_13_NE_BUF', 2026, 13, 'REG', now() - interval '17 days', 'NE', 'BUF', 10, 13)`);
    await c.query(`insert into lineups select '2026_13_NE_BUF', team, side, pos_abb, pos_slot, grp, formation, sort_order, starter, player_id
                     from lineups where game_id = '2026_14_NE_BUF'`);
    await c.query(`insert into player_games values
      ('NE-QB', 2026, 13, 'NE', 'BUF', true, 'QB', '{"ppr": 10.1, "pyd": 180, "sk": 4}'),
      ('NE-WR1', 2026, 13, 'NE', 'BUF', true, 'WR', '{"ppr": 8, "recyd": 40, "ryd": 5}'),
      ('NE-WR1', 2026, 14, 'NE', 'BUF', true, 'WR', '{"ppr": 12, "recyd": 60}')`);
    // Week 12: only the No. 2 receiver has a stat line. He must not be counted as the No. 1.
    await c.query(`insert into games (game_id, season, week, game_type, kickoff, away_team, home_team, away_score, home_score)
                   values ('2026_12_NE_BUF', 2026, 12, 'REG', now() - interval '24 days', 'NE', 'BUF', 7, 9)`);
    await c.query(`insert into lineups select '2026_12_NE_BUF', team, side, pos_abb, pos_slot, grp, formation, sort_order, starter, player_id
                     from lineups where game_id = '2026_14_NE_BUF'`);
    await c.query(`insert into player_games values ('NE-WR2', 2026, 12, 'NE', 'BUF', true, 'WR', '{"ppr": 30, "recyd": 200}')`);
    await c.end();
    body = (await s.get(`/api/match?game=${LIVE_GAME}`)).json;
  });

  test('players carry their jersey number, or null', () => {
    const off = body.teams.CHI.off;
    assert.equal(off.find((p) => p.id === 'CHI-QB').number, 18);
    assert.equal(off.find((p) => p.id === 'CHI-TE').number, null);
    assert.equal(body.teams.BUF.off.find((p) => p.id === 'BUF-QB').number, 17);
  });

  test('allowed: per-game averages by role, over games before this one, with the league average', () => {
    const buf = body.allowed.BUF;
    assert.equal(buf.QB.games, 2);
    assert.equal(buf.QB.pyd, 230);              // (180 + 280) / 2
    assert.equal(buf.QB.ppr, 12.1);             // (10.1 + 14.1) / 2
    assert.equal(buf.QB.sk, 2);
    assert.deepEqual([buf.WR1.games, buf.WR1.ppr, buf.WR1.yds], [2, 10, 52.5]);
    assert.ok(buf.WR1.lg.ppr > 0 && buf.QB.lg.ppr > 0);
    assert.deepEqual([buf.WR2.games, buf.WR2.yds], [1, 200]);
    assert.equal(body.allowed.CHI, undefined, 'no history against CHI: nothing is made up');
  });
});
