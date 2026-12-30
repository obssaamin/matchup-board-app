import { db, send } from './_db.js';
import { fetchScoreboard, parseScoreboard } from './_espn.js';

// GET /api/scores
// Live scores for the games on ESPN's current scoreboard, keyed by our game id. The home screen uses it while games are on.
export default async function handler(req, res) {
  try {
    const events = parseScoreboard(await fetchScoreboard());
    if (!events.length) return send(res, 200, { games: {} }, 's-maxage=30');
    const pool = db();
    const rows = (await pool.query('select game_id, espn_id from games where espn_id = any($1)', [events.map((e) => e.espnId)])).rows;
    const ours = Object.fromEntries(rows.map((r) => [r.espn_id, r.game_id]));
    const games = {};
    for (const e of events) {
      if (!ours[e.espnId]) continue;
      games[ours[e.espnId]] = { state: e.status.state, period: e.status.period, display: e.status.display, detail: e.status.detail,
        away: e.away ? e.away.score : null, home: e.home ? e.home.score : null };
    }
    const anyLive = Object.values(games).some((x) => x.state === 'in');
    send(res, 200, { games, updatedAt: new Date().toISOString() }, anyLive ? 's-maxage=15, stale-while-revalidate=30' : 's-maxage=120, stale-while-revalidate=300');
  } catch (e) {
    // the scoreboard is a nicety: the home screen works without it
    send(res, 502, { error: `Live scores unavailable (${e.message})` });
  }
}
