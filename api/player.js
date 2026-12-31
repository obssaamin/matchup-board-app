import { db, send, params, team, weekList, latestSeason } from './_db.js';

// GET /api/player?id=00-0039361&week=17
// One player's page: who he is, the chosen week's projection, his injury designations and every game this season.
export default async function handler(req, res) {
  try {
    const pool = db();
    const q = params(req);
    const id = q.get('id');
    if (!id) return send(res, 400, { error: 'id is required' });
    const season = await latestSeason(pool);
    const player = (await pool.query(
      `select p.player_id, p.full_name, p.position, p.team, p.jersey_number, to_jsonb(p)->>'headshot_url' as photo,
              t.abbr as t_abbr, t.name as t_name, t.nick as t_nick, t.color as t_color
         from players p left join teams t on t.abbr = p.team where p.player_id = $1`, [id])).rows[0];
    if (!player) return send(res, 404, { error: 'player not found' });

    const { currentWeek } = await weekList(pool, season);
    const week = Number(q.get('week')) || currentWeek;

    const games = (await pool.query(
      `select pg.week, pg.team, pg.opponent, pg.is_away, pg.grp, pg.stats, pr.proj_ppr
         from player_games pg
         left join games g on g.season = pg.season and g.week = pg.week and (g.home_team = pg.team or g.away_team = pg.team)
         left join projections pr on pr.game_id = g.game_id and pr.player_id = pg.player_id
        where pg.player_id = $1 and pg.season = $2
        order by pg.week desc`, [id, season])).rows;

    const next = (await pool.query(
      `select g.game_id, g.week, g.kickoff, g.home_team, g.away_team,
              pr.grp, pr.proj_ppr, pr.floor_ppr, pr.ceil_ppr, pr.proj, pr.drivers, pr.confidence, pr.availability
         from games g
         left join projections pr on pr.game_id = g.game_id and pr.player_id = $1
        where g.season = $2 and g.week = $3 and (g.home_team = $4 or g.away_team = $4)`, [id, season, week, player.team])).rows[0];

    const injuries = (await pool.query(
      `select week, status, detail from injuries where player_id = $1 and season = $2 and week <= $3 order by week desc limit 1`,
      [id, season, week])).rows[0] || null;

    const out = injuries && injuries.week === week && injuries.status === 'Out';
    send(res, 200, {
      season, week,
      player: {
        id: player.player_id, name: player.full_name, pos: player.position, grp: games[0]?.grp || next?.grp || player.position,
        number: player.jersey_number, photo: player.photo, team: player.t_abbr ? team(player, 't') : null,
      },
      injury: injuries,
      next: next ? {
        game: next.game_id, week: next.week, kickoff: next.kickoff,
        opp: next.home_team === player.team ? next.away_team : next.home_team, away: next.away_team === player.team,
        projection: next.proj_ppr === null || out ? null : {
          grp: next.grp, proj: Number(next.proj_ppr), floor: Number(next.floor_ppr), ceil: Number(next.ceil_ppr),
          line: next.proj, drivers: next.drivers, confidence: next.confidence, availability: next.availability,
        },
      } : null,
      games: games.map((r) => ({
        week: r.week, opp: r.opponent, away: r.is_away, team: r.team, s: r.stats,
        proj: r.proj_ppr === null ? null : Number(r.proj_ppr),
      })),
    });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
}
