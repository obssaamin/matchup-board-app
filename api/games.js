import { db, send, params, team, market, weekList, latestSeason, STATUS_SQL } from './_db.js';

// GET /api/games?week=10[&season=2026]
// Returns the games for a week (with the betting line), plus the list of weeks for the dropdown.
export default async function handler(req, res) {
  try {
    const pool = db();
    const q = params(req);
    let season = parseInt(q.get('season') || '0', 10);
    if (!season) season = await latestSeason(pool);
    if (!season) return send(res, 200, { season: null, week: null, currentWeek: null, weeks: [], games: [] });

    const { weeks, currentWeek } = await weekList(pool, season);
    const week = parseInt(q.get('week') || '0', 10) || currentWeek;

    const rows = (await pool.query(
      `select g.game_id, g.week, g.kickoff, g.away_score, g.home_score, g.stadium, g.espn_id,
              g.spread_line, g.total_line, g.home_moneyline, g.away_moneyline, g.roof, g.temp, g.wind,
              ${STATUS_SQL} as status,
              a.abbr as a_abbr, a.name as a_name, a.nick as a_nick, a.color as a_color,
              h.abbr as h_abbr, h.name as h_name, h.nick as h_nick, h.color as h_color
         from games g
         join teams a on a.abbr = g.away_team
         join teams h on h.abbr = g.home_team
        where g.season = $1 and g.week = $2
        order by g.kickoff, g.game_id`, [season, week])).rows;

    send(res, 200, {
      season, week, currentWeek,
      weeks: weeks.map((w) => ({ week: w.week, type: w.type, first: w.first, last: w.last })),
      games: rows.map((r) => ({
        id: r.game_id, week: r.week, kickoff: r.kickoff, status: r.status, stadium: r.stadium, market: market(r),
        away: { ...team(r, 'a'), score: r.away_score }, home: { ...team(r, 'h'), score: r.home_score },
      })),
    });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
}
