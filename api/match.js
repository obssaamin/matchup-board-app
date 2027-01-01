import { db, send, params, team, market, STATUS_SQL } from './_db.js';

// GET /api/match?game=2026_10_JAX_TEN
// Everything the game page needs for both teams: starters, 0-10 matchup ratings (10 = easiest), who each player faces,
// injury report, the last five games, the betting market, and the pre-game PPR projections.
export default async function handler(req, res) {
  try {
    const pool = db();
    const id = params(req).get('game');
    if (!id) return send(res, 400, { error: 'game is required' });

    const g = (await pool.query(
      `select g.*, ${STATUS_SQL} as status,
              a.abbr as a_abbr, a.name as a_name, a.nick as a_nick, a.color as a_color,
              h.abbr as h_abbr, h.name as h_name, h.nick as h_nick, h.color as h_color
         from games g join teams a on a.abbr = g.away_team join teams h on h.abbr = g.home_team
        where g.game_id = $1`, [id])).rows[0];
    if (!g) return send(res, 404, { error: 'game not found' });

    const lineup = (await pool.query(
      `select l.team, l.side, l.pos_abb, l.pos_slot, l.grp, l.formation, l.sort_order, l.starter, l.player_id,
              coalesce(p.full_name, l.player_id) as full_name, coalesce(p.last_name, l.player_id) as last_name, to_jsonb(p)->>'headshot_url' as photo,
              p.jersey_number, r.rating, r.faces_player_id
         from lineups l
         left join players p on p.player_id = l.player_id
         left join ratings r on r.game_id = l.game_id and r.team = l.team and r.side = l.side and r.player_id = l.player_id
        where l.game_id = $1`, [id])).rows;

    // Projections for the fantasy positions, with the real PPR once the game is over.
    const projRows = (await pool.query(
      `select pr.player_id, pr.team, pr.grp, pr.proj_ppr, pr.floor_ppr, pr.ceil_ppr, pr.proj, pr.drivers, pr.confidence, pr.availability,
              coalesce(p.full_name, pr.player_id) as full_name, coalesce(p.last_name, pr.player_id) as last_name, to_jsonb(p)->>'headshot_url' as photo,
              pg.stats->>'ppr' as actual_ppr
         from projections pr
         left join players p on p.player_id = pr.player_id
         left join player_games pg on pg.player_id = pr.player_id and pg.season = $2 and pg.week = $3
        where pr.game_id = $1
          and not exists (select 1 from injuries i where i.player_id = pr.player_id and i.season = $2 and i.week = $3 and i.status = 'Out')
        order by pr.proj_ppr desc`, [id, g.season, g.week])).rows;

    const ids = [...new Set([...lineup.map((r) => r.player_id), ...projRows.map((r) => r.player_id)])];
    // Kickers and D/ST are not depth chart starters. Take the projected kicker, or else the team's latest one.
    const special = [];
    for (const t of [g.away_team, g.home_team]) {
      let k = projRows.find((r) => r.team === t && r.grp === 'K');
      k ||= (await pool.query(
        `select pg.player_id, coalesce(p.full_name, pg.player_id) as full_name, coalesce(p.last_name, pg.player_id) as last_name, to_jsonb(p)->>'headshot_url' as photo
           from player_games pg left join players p on p.player_id = pg.player_id
          where pg.season = $1 and pg.week < $2 and pg.team = $3 and pg.grp = 'K'
          order by pg.week desc limit 1`, [g.season, g.week, t])).rows[0];
      if (k) special.push({ team: t, grp: 'K', id: k.player_id, name: k.last_name, full: k.full_name, photo: k.photo });
      special.push({ team: t, grp: 'DST', id: `DST:${t}`, name: `${t} D/ST`, full: `${t} D/ST` });
    }
    const historyIds = [...lineup.map((r) => r.player_id), ...special.map((s) => s.id)];
    const [games, inj] = ids.length ? await Promise.all([
      pool.query(
        `select player_id, week, opponent, is_away, stats from (
           select player_id, week, opponent, is_away, stats,
                  row_number() over (partition by player_id order by week desc) as rn
             from player_games where season = $1 and week < $2 and player_id = any($3)) t
          where rn <= 5 order by player_id, week desc`, [g.season, g.week, historyIds]),
      pool.query('select player_id, status, detail from injuries where season = $1 and week = $2 and player_id = any($3)', [g.season, g.week, ids]),
    ]) : [{ rows: [] }, { rows: [] }];

    // Where each quarterback finished among all quarterbacks that week, by fantasy points.
    const ranks = (await pool.query(
      `select player_id, week, rank() over (partition by week order by coalesce((stats->>'ppr')::numeric, 0) desc) as rank
         from player_games where season = $1 and week < $2 and grp = 'QB'`, [g.season, g.week])).rows;
    const qbRank = Object.fromEntries(ranks.map((r) => [`${r.player_id}|${r.week}`, Number(r.rank)]));

    const recent = {};
    for (const r of games.rows) {
      const rank = qbRank[`${r.player_id}|${r.week}`];
      (recent[r.player_id] ||= []).push({ week: r.week, opp: r.opponent, away: r.is_away, s: rank ? { ...r.stats, rank } : r.stats });
    }
    const injury = Object.fromEntries(inj.rows.map((r) => [r.player_id, { status: r.status, detail: r.detail }]));

    const teams = { [g.away_team]: { off: [], def: [], formation: null }, [g.home_team]: { off: [], def: [], formation: null } };
    for (const r of lineup) {
      const t = teams[r.team];
      if (!t) continue;
      if (r.side === 'def' && r.starter) t.formation = r.formation;
      t[r.side].push({
        id: r.player_id, name: r.last_name, full: r.full_name, number: r.jersey_number, photo: r.photo, pos: r.pos_abb, grp: r.grp, slot: r.pos_slot,
        order: r.sort_order, starter: r.starter, rating: r.rating === null ? null : Number(r.rating),
        faces: r.faces_player_id, injury: injury[r.player_id] || null, games: recent[r.player_id] || [],
      });
    }

    for (const { team: t, ...p } of special) (teams[t].st ||= []).push({ ...p, pos: p.grp === 'DST' ? 'D/ST' : 'K', injury: injury[p.id] || null, games: recent[p.id] || [] });

    // What each defense in this game has allowed lately to the offensive role it will face, for the Analysis tab:
    // per-game averages over its last five games before this one, beside the league's average for the same role.
    // Roles come from the depth chart each past game was rated with.
    const allowedRows = (await pool.query(
      `with roles as (
         -- number the receivers (backs, tight ends) before joining stats, so a No. 1 without a line is not replaced
         select game_id, team, player_id,
                pos_abb || case when pos_abb = 'QB' then ''
                  else (row_number() over (partition by game_id, team, pos_abb order by sort_order, pos_slot))::text end as role
           from lineups where side = 'off' and pos_abb in ('QB', 'RB', 'WR', 'TE')),
       lines as (
         select pg.opponent as def, pg.week, l.role,
                coalesce((pg.stats->>'ppr')::numeric, 0) as ppr, coalesce((pg.stats->>'pyd')::numeric, 0) as pyd,
                coalesce((pg.stats->>'sk')::numeric, 0) as sk,
                coalesce((pg.stats->>'ryd')::numeric, 0) + coalesce((pg.stats->>'recyd')::numeric, 0) as yds
           from roles l
           join games gm on gm.game_id = l.game_id
           join player_games pg on pg.player_id = l.player_id and pg.season = gm.season and pg.week = gm.week
          where gm.season = $1 and gm.week < $2),
       recent as (select *, row_number() over (partition by def, role order by week desc) as rn from lines),
       league as (select role, avg(ppr) as ppr, avg(pyd) as pyd, avg(sk) as sk, avg(yds) as yds from lines group by role)
       select r.def, r.role, count(*) as games, avg(r.ppr) as ppr, avg(r.pyd) as pyd, avg(r.sk) as sk, avg(r.yds) as yds,
              lg.ppr as lg_ppr, lg.pyd as lg_pyd, lg.sk as lg_sk, lg.yds as lg_yds
         from recent r join league lg using (role)
        where r.rn <= 5 and r.def = any($3) and r.role in ('QB', 'RB1', 'WR1', 'WR2', 'TE1')
        group by r.def, r.role, lg.ppr, lg.pyd, lg.sk, lg.yds`, [g.season, g.week, [g.away_team, g.home_team]])).rows;
    const allowed = {};
    const r1 = (n) => Math.round(Number(n) * 10) / 10;
    for (const r of allowedRows) {
      const keys = r.role === 'QB' ? ['ppr', 'pyd', 'sk'] : ['ppr', 'yds'];
      (allowed[r.def] ||= {})[r.role] = {
        games: Number(r.games), ...Object.fromEntries(keys.map((k) => [k, r1(r[k])])),
        lg: Object.fromEntries(keys.map((k) => [k, r1(r[`lg_${k}`])])),
      };
    }

    // actual PPR is only trusted when stats for this team have been loaded (nflverse posts them overnight)
    const final = g.status === 'final';
    const loaded = {};
    for (const r of projRows) if (r.actual_ppr !== null) loaded[r.team] = true;
    const projections = { [g.away_team]: [], [g.home_team]: [] };
    for (const r of projRows) {
      if (!projections[r.team]) continue;
      projections[r.team].push({
        id: r.player_id, name: r.last_name, full: r.full_name, photo: r.photo, grp: r.grp, team: r.team,
        proj: Number(r.proj_ppr), floor: Number(r.floor_ppr), ceil: Number(r.ceil_ppr), line: r.proj, drivers: r.drivers,
        confidence: r.confidence, availability: r.availability, injury: injury[r.player_id] || null,
        actual: final && loaded[r.team] ? Number(r.actual_ppr ?? 0) : null,
      });
    }

    send(res, 200, {
      game: {
        id: g.game_id, season: g.season, week: g.week, type: g.game_type, kickoff: g.kickoff, status: g.status, stadium: g.stadium,
        market: market(g), hasLive: !!g.espn_id,
        away: { ...team(g, 'a'), score: g.away_score }, home: { ...team(g, 'h'), score: g.home_score },
      },
      teams, projections, allowed,
    });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
}
