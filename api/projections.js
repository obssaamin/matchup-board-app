import { db, send, params, weekList, latestSeason, STATUS_SQL } from './_db.js';

// GET /api/projections?week=15[&pos=WR][&season=2026]
// Every projection for the week (players, kickers and D/ST), with the matchup and market context behind each number.
export default async function handler(req, res) {
  try {
    const pool = db();
    const q = params(req);
    let season = parseInt(q.get('season') || '0', 10);
    if (!season) season = await latestSeason(pool);
    if (!season) return send(res, 200, { season: null, week: null, players: [] });
    const { weeks, currentWeek } = await weekList(pool, season);
    const week = parseInt(q.get('week') || '0', 10) || currentWeek;
    const pos = (q.get('pos') || '').toUpperCase();
    const posOk = ['QB', 'RB', 'WR', 'TE', 'K', 'DST'].includes(pos);

    const rows = (await pool.query(
      `select pr.player_id, pr.team, pr.grp, pr.proj_ppr, pr.floor_ppr, pr.ceil_ppr, pr.drivers, pr.confidence, pr.availability,
              g.game_id, g.kickoff, g.away_team, g.home_team, g.spread_line, g.total_line, ${STATUS_SQL} as status,
              coalesce(p.full_name, pr.player_id) as full_name, pg.stats->>'ppr' as actual_ppr
         from projections pr
         join games g on g.game_id = pr.game_id
         left join players p on p.player_id = pr.player_id
         left join player_games pg on pg.player_id = pr.player_id and pg.season = g.season and pg.week = g.week
        where g.season = $1 and g.week = $2 ${posOk ? 'and pr.grp = $3' : ''}
          and not exists (select 1 from injuries i where i.player_id = pr.player_id and i.season = $1 and i.week = $2 and i.status = 'Out')
        order by pr.proj_ppr desc`, posOk ? [season, week, pos] : [season, week])).rows;

    send(res, 200, {
      season, week, currentWeek, pos: posOk ? pos : null,
      weeks: weeks.map((w) => ({ week: w.week, type: w.type, first: w.first, last: w.last })),
      players: rows.map((r) => ({
        id: r.player_id, name: r.full_name, team: r.team, grp: r.grp, game: r.game_id, kickoff: r.kickoff, status: r.status,
        opp: r.team === r.home_team ? r.away_team : r.home_team, away: r.team === r.away_team,
        proj: Number(r.proj_ppr), floor: Number(r.floor_ppr), ceil: Number(r.ceil_ppr),
        rating: r.drivers && r.drivers.rating !== undefined ? r.drivers.rating : null,
        marketPct: r.drivers ? r.drivers.market_pct : 0, matchupPct: r.drivers ? r.drivers.matchup_pct : 0,
        confidence: r.confidence, availability: r.availability,
        actual: r.status === 'final' && r.actual_ppr !== null ? Number(r.actual_ppr) : null,
      })),
    });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
}
