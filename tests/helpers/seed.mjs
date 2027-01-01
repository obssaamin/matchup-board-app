// Seeds a throwaway Postgres with a small, fixed season so integration, API, security and E2E tests share one world.
//
//   Week 14 (finished)   NE @ BUF  20-27      final scores, player_games and projections with actual PPR
//   Week 15 (this week)  CHI @ BUF  in play   kicked off an hour ago, has an ESPN id (the mock feed answers for 401)
//                        NE @ MIA   upcoming  in two days, no ESPN id
//
// Times are relative to now(), so "live" and "upcoming" stay true whenever the tests run.
// One NE receiver has an HTML payload as his name: the security tests check it is never executed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const XSS_NAME = 'Evil <img src=x onerror="window.__xss=1"> Receiver';
export const LIVE_GAME = '2026_15_CHI_BUF';
export const UPCOMING_GAME = '2026_15_NE_MIA';
export const FINAL_GAME = '2026_14_NE_BUF';

export const SLEEPER_PLAYERS = [
  ['1001', 'BUF-QB', 'QB', 'BUF', null], ['1002', 'BUF-RB', 'RB', 'BUF', null], ['1003', 'NE-RB', 'RB', 'NE', 'Out'],
  ['1004', 'CHI-WR1', 'WR', 'CHI', null], ['1005', 'NE-WR2', 'WR', 'NE', null], ['1006', null, 'TE', 'KC', null],
  ['1007', 'MIA-TE', 'TE', 'MIA', null], ['1008', 'BUF-K', 'K', 'BUF', null], ['MIA', 'DST:MIA', 'DEF', 'MIA', null],
  ['1009', 'MIA-WR1', 'WR', 'MIA', null], ['1010', 'BUF-TE', 'TE', 'BUF', 'Questionable'], ['1011', 'CHI-WR2', 'WR', 'CHI', null],
  ['1013', 'CHI-QB', 'QB', 'CHI', null], ['1014', 'CHI-RB', 'RB', 'CHI', null], ['1015', 'MIA-RB', 'RB', 'MIA', null],
  ['1016', 'BUF-WR1', 'WR', 'BUF', null], ['1017', 'MIA-WR2', 'WR', 'MIA', null], ['1018', 'NE-TE', 'TE', 'NE', null],
  ['1019', 'NE-WR1', 'WR', 'NE', null], ['1020', 'MIA-K', 'K', 'MIA', null], ['BUF', 'DST:BUF', 'DEF', 'BUF', null],
];

export function testUrl() {
  return process.env.DATABASE_URL_TEST || null;
}

const TEAMS = [
  ['BUF', 'Buffalo Bills', 'Bills', 'Buffalo', '#00338D'], ['CHI', 'Chicago Bears', 'Bears', 'Chicago', '#0B162A'],
  ['NE', 'New England Patriots', 'Patriots', 'New England', '#002244'], ['MIA', 'Miami Dolphins', 'Dolphins', 'Miami', '#008E97'],
];
const OFF = [['QB', 1, 'QB'], ['RB', 1, 'RB'], ['WR', 1, 'WR'], ['WR', 2, 'WR'], ['WR', 8, 'WR'], ['TE', 1, 'TE'],
  ['LT', 3, 'OL'], ['LG', 4, 'OL'], ['C', 5, 'OL'], ['RG', 6, 'OL'], ['RT', 7, 'OL']];
const DEF = [['LDE', 1, 'DL'], ['LDT', 2, 'DL'], ['RDT', 3, 'DL'], ['RDE', 4, 'DL'], ['SLB', 5, 'LB'], ['MLB', 6, 'LB'], ['WLB', 7, 'LB'],
  ['LCB', 8, 'CB'], ['RCB', 9, 'CB'], ['FS', 10, 'S'], ['SS', 11, 'S']];

// Named fantasy players (the rest of each lineup gets generated ids). ESPN ids match the mock feed.
const NAMED = {
  'BUF-QB': ['Josh Allen', 'Allen', '3918298'], 'BUF-RB': ['James Cook', 'Cook', null], 'BUF-WR1': ['Khalil Shakir', 'Shakir', null],
  'BUF-WR2': ['Keon Coleman', 'Coleman', null], 'BUF-TE': ['Dalton Kincaid', 'Kincaid', null],
  'CHI-QB': ['Caleb Williams', 'Williams', '4431611'], 'CHI-WR1': ['DJ Moore', 'Moore', '3915416'], 'CHI-RB': ["D'Andre Swift", 'Swift', null],
  'NE-QB': ['Drake Maye', 'Maye', null], 'NE-WR1': [XSS_NAME, 'Evil', null], 'MIA-QB': ['Tua Tagovailoa', 'Tagovailoa', null],
  'MIA-WR1': ['Tyreek Hill', 'Hill', null],
};
// Jersey numbers. Anyone not listed wears 50; CHI's tight end has none on file.
export const JERSEYS = { 'BUF-QB': 17, 'BUF-RB': 4, 'BUF-WR1': 10, 'CHI-QB': 18, 'CHI-WR1': 2, 'CHI-RB': 4, 'CHI-TE': null,
  'CHI-LT': 72, 'CHI-RT': 58, 'NE-QB': 10 };
const pid = (team, abb, slot) => {
  const k = abb === 'WR' ? `${team}-WR${{ 1: 1, 2: 2, 8: 3 }[slot]}` : `${team}-${abb}`;
  return k;
};

export async function resetAndSeed(url = testUrl()) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('drop schema if exists public cascade; create schema public;');
    await client.query(fs.readFileSync(path.join(root, 'db/schema.sql'), 'utf8'));
    const q = (sql, params) => client.query(sql, params);

    for (const [abbr, name, nick, city, color] of TEAMS) {
      await q('insert into teams (abbr, name, nick, city, conf, color) values ($1, $2, $3, $4, $5, $6)', [abbr, name, nick, city, 'AFC', color]);
    }
    const game = (id, wk, offset, away, home, as, hs, espn, spread, total) => q(
      `insert into games (game_id, season, week, game_type, kickoff, away_team, home_team, away_score, home_score, stadium, espn_id, spread_line, total_line, roof)
       values ($1, 2026, $2, 'REG', now() + $3::interval, $4, $5, $6, $7, 'Test Field', $8, $9, $10, 'outdoors')`,
      [id, wk, offset, away, home, as, hs, espn, spread, total]);
    await game(FINAL_GAME, 14, '-10 days', 'NE', 'BUF', 20, 27, null, 6.5, 44.5);
    await game(LIVE_GAME, 15, '-1 hour', 'CHI', 'BUF', null, null, '401', 3.5, 47.5);
    await game(UPCOMING_GAME, 15, '2 days', 'NE', 'MIA', null, null, null, -2.5, 42.0);

    // players, lineups and ratings for every team in every week-15 game, plus week 14 for NE/BUF
    const players = new Map();
    const addPlayer = (id, team, pos) => {
      if (players.has(id)) return;
      const [full, last, espn] = NAMED[id] || [`${team} ${id.split('-')[1]}`, id.split('-')[1], null];
      players.set(id, [id, full, last, pos, team, espn]);
    };
    for (const [gid, away, home] of [[LIVE_GAME, 'CHI', 'BUF'], [UPCOMING_GAME, 'NE', 'MIA'], [FINAL_GAME, 'NE', 'BUF']]) {
      for (const team of [away, home]) {
        const opp = team === away ? home : away;
        for (const [i, [abb, slot, grp]] of OFF.entries()) {
          const id = pid(team, abb, slot);
          addPlayer(id, team, abb);
          await q('insert into lineups values ($1, $2, $3, $4, $5, $6, $7, $8, true, $9)', [gid, team, 'off', abb, slot, grp, '3WR 1TE', abb === 'WR' ? { 1: 1, 2: 2, 8: 3 }[slot] : 1, id]);
          await q('insert into ratings values ($1, $2, $3, $4, $5, 0.5, 0.5, $6)', [gid, team, 'off', id, ((i * 7) % 100) / 10, `${opp}-${DEF[i % DEF.length][0]}`]);
        }
        for (const [i, [abb, slot, grp]] of DEF.entries()) {
          const id = `${team}-${abb}`;
          addPlayer(id, team, abb);
          await q('insert into lineups values ($1, $2, $3, $4, $5, $6, $7, 1, true, $8)', [gid, team, 'def', abb, slot, grp, '4-3', id]);
          await q('insert into ratings values ($1, $2, $3, $4, $5, 0.5, 0.5, null)', [gid, team, 'def', id, ((i * 3) % 100) / 10]);
        }
      }
    }
    for (const t of ['BUF', 'CHI', 'NE', 'MIA']) addPlayer(`${t}-K`, t, 'K');
    for (const [id, full, last, pos, team, espn] of players.values()) {
      await q('insert into players (player_id, full_name, last_name, position, team, jersey_number, espn_id) values ($1, $2, $3, $4, $5, $6, $7)', [id, full, last, pos, team, id in JERSEYS ? JERSEYS[id] : 50, espn]);
    }

    // projections: fantasy positions for every game, plus K and D/ST
    const proj = (gid, id, team, grp, ppr, availability = null) => q(
      `insert into projections values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [gid, id, team, grp, ppr, Math.max(0, ppr - 6), ppr + 6, { pyd: grp === 'QB' ? 250 : 0, rec: grp === 'WR' ? 5 : 0 },
        { base: ppr, market_pct: 2.5, matchup_pct: -1.5, rating: 5.5 }, 'high', availability]);
    const fantasy = [['QB', 21], ['RB', 15], ['WR1', 13], ['WR2', 9], ['TE', 7]];
    for (const [gid, teams] of [[LIVE_GAME, ['CHI', 'BUF']], [UPCOMING_GAME, ['NE', 'MIA']], [FINAL_GAME, ['NE', 'BUF']]]) {
      for (const [ti, team] of teams.entries()) {
        for (const [k, ppr] of fantasy) await proj(gid, `${team}-${k}`, team, k.replace(/\d/, ''), ppr + ti);
        await proj(gid, `${team}-K`, team, 'K', 8);
        await proj(gid, `DST:${team}`, team, 'DST', 6);
      }
    }

    // Sleeper ids for the Lineup tab (see tests/helpers/sleeper-mock.mjs). 1006 is a player we have no data for, on a
    // team with no game this week; NE's RB is Out according to Sleeper only.
    for (const [sid, gsis, pos, team, injury] of SLEEPER_PLAYERS) {
      const name = gsis && players.has(gsis) ? players.get(gsis)[1] : sid === '1006' ? 'Travis Kelce' : `${team} D/ST`;
      await q('insert into sleeper_players (sleeper_id, gsis_id, full_name, position, team, injury_status) values ($1, $2, $3, $4, $5, $6)',
        [sid, gsis, name, pos, team, injury]);
    }

    // week 14 results, and recent games for the stats tab
    for (const [id, team, opp, away, grp, ppr] of [['BUF-QB', 'BUF', 'NE', false, 'QB', 31.2], ['BUF-RB', 'BUF', 'NE', false, 'RB', 18.5],
      ['NE-QB', 'NE', 'BUF', true, 'QB', 14.1], ['BUF-WR1', 'BUF', 'NE', false, 'WR', 4.0], ['BUF-K', 'BUF', 'NE', false, 'K', 9]]) {
      await q('insert into player_games values ($1, 2026, 14, $2, $3, $4, $5, $6)', [id, team, opp, away, grp, { ppr, pyd: grp === 'QB' ? 280 : 0 }]);
    }
    // injuries this week: CHI's WR2 is Out (never projected), BUF's TE is Questionable
    await q("insert into injuries values (2026, 15, 'CHI-WR2', 'CHI', 'Out', 'Hamstring'), (2026, 15, 'BUF-TE', 'BUF', 'Questionable', 'Ankle')");
    await q("insert into sync_runs (finished_at, ok, summary) values (now() - interval '2 hours', true, $1)", [{ season: 2026, games: 3, players: players.size }]);
    await q("insert into sync_runs (finished_at, ok, error) values (now() - interval '1 hour', false, 'boom')");
  } finally {
    await client.end();
  }
}
