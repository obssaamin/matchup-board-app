import { db, send, params, STATUS_SQL } from './_db.js';
import { fetchSummary, parseSummary, pprOf, normName } from './_espn.js';

// GET /api/live?game=2026_15_CHI_BUF
// Live fantasy PPR for every player in a game: stats so far, the pre-game projection, and a projected final
// (points so far plus the pre-game projection scaled by the share of the game left).
// Falls back to nflverse stats for finished games if the live feed is unreachable.
const r1 = (n) => Math.round(n * 10) / 10;
const GRP = { QB: 'QB', RB: 'RB', FB: 'RB', HB: 'RB', WR: 'WR', TE: 'TE' };

export default async function handler(req, res) {
  try {
    const pool = db();
    const id = params(req).get('game');
    if (!id) return send(res, 400, { error: 'game is required' });
    const g = (await pool.query(
      `select g.game_id, g.season, g.week, g.kickoff, g.espn_id, g.home_team, g.away_team, g.home_score, g.away_score, ${STATUS_SQL} as status
         from games g where g.game_id = $1`, [id])).rows[0];
    if (!g) return send(res, 404, { error: 'game not found' });

    const proj = (await pool.query(
      `select pr.player_id, pr.team, pr.grp, pr.proj_ppr, pr.floor_ppr, pr.ceil_ppr, pr.proj,
              coalesce(p.full_name, pr.player_id) as full_name, p.espn_id, pg.stats->>'ppr' as final_ppr
         from projections pr
         left join players p on p.player_id = pr.player_id
         left join player_games pg on pg.player_id = pr.player_id and pg.season = $2 and pg.week = $3
        where pr.game_id = $1 and pr.grp in ('QB', 'RB', 'WR', 'TE')`, [id, g.season, g.week])).rows;
    const projBy = Object.fromEntries(proj.map((r) => [r.player_id, r]));
    const projFor = (r) => (r ? { ppr: Number(r.proj_ppr), floor: Number(r.floor_ppr), ceil: Number(r.ceil_ppr), line: r.proj } : null);

    // ---- live feed
    let feed = null, feedError = null;
    if (g.espn_id) {
      try { feed = parseSummary(await fetchSummary(g.espn_id)); } catch (e) { feedError = e.message; }
    } else feedError = 'No live feed id for this game';

    if (!feed || !feed.players.length && feed.status.state !== 'pre' && feed.status.state !== 'in') {
      // nothing usable from the feed
      if (g.status === 'final' && proj.some((r) => r.final_ppr !== null)) {
        const players = proj.map((r) => ({
          id: r.player_id, espnId: r.espn_id, name: r.full_name, team: r.team, grp: r.grp, live: null,
          ppr: Number(r.final_ppr ?? 0), proj: projFor(r), ros: 0, pace: Number(r.final_ppr ?? 0),
        })).sort((a, b) => b.ppr - a.ppr);
        return send(res, 200, {
          game: { id, state: 'post', period: null, display: null, detail: 'Final', remaining: 0, score: { away: g.away_score, home: g.home_score } },
          players, source: 'nflverse', updatedAt: new Date().toISOString(),
        }, 's-maxage=300, stale-while-revalidate=600');
      }
      return send(res, 502, { error: feedError ? `Live stats are unavailable right now (${feedError}).` : 'The live feed returned no data for this game.' });
    }

    // ---- match ESPN athletes to our players: by ESPN id first, then by team and name
    const espnIds = feed.players.map((p) => p.espnId);
    const known = (await pool.query('select player_id, full_name, position, espn_id from players where espn_id = any($1)', [espnIds])).rows;
    const byEspn = Object.fromEntries(known.map((r) => [r.espn_id, r]));
    const byName = {};
    for (const r of proj) byName[`${r.team}|${normName(r.full_name)}`] = r;
    const home = feed.teams.find((t) => t.homeAway === 'home'), away = feed.teams.find((t) => t.homeAway === 'away');
    const teamOf = (p) => (p.homeAway === 'home' ? g.home_team : p.homeAway === 'away' ? g.away_team : null)
      || (p.teamEspnId && home && p.teamEspnId === home.espnId ? g.home_team : p.teamEspnId && away && p.teamEspnId === away.espnId ? g.away_team : null);

    const remFrac = feed.remaining === null ? null : Math.min(1, Math.max(0, feed.remaining / 3600));
    const out = new Map();
    for (const p of feed.players) {
      if (!p.stats.pass && !p.stats.rush && !p.stats.rec) continue;   // defenders and kickers are not part of PPR
      const team = teamOf(p);
      const k = byEspn[p.espnId];
      const pr = (k && projBy[k.player_id]) || (team && byName[`${team}|${normName(p.name)}`]) || null;
      const pid = pr ? pr.player_id : k ? k.player_id : null;
      const grp = pr ? pr.grp : k ? GRP[k.position] || null : p.stats.pass && p.stats.pass.att > 0 ? 'QB' : null;
      const ppr = pprOf(p.stats);
      out.set(pid || `espn:${p.espnId}`, { id: pid, espnId: p.espnId, name: pr ? pr.full_name : (k ? k.full_name : p.name), team, grp, live: p.stats, ppr, pr });
    }
    for (const r of proj) {
      if (!out.has(r.player_id)) out.set(r.player_id, { id: r.player_id, espnId: r.espn_id, name: r.full_name, team: r.team, grp: r.grp, live: null, ppr: 0, pr: r });
    }
    const players = [...out.values()].map((x) => {
      const pj = projFor(x.pr);
      const ros = pj && remFrac !== null ? r1(pj.ppr * remFrac) : null;
      return { id: x.id, espnId: x.espnId, name: x.name, team: x.team, grp: x.grp, live: x.live, ppr: x.ppr, proj: pj,
        ros, pace: ros === null ? null : r1(x.ppr + ros) };
    }).sort((a, b) => b.ppr - a.ppr || (b.proj ? b.proj.ppr : 0) - (a.proj ? a.proj.ppr : 0));

    const st = feed.status;
    const cache = st.state === 'in' ? 's-maxage=10, stale-while-revalidate=30' : st.state === 'post' ? 's-maxage=300, stale-while-revalidate=600' : 's-maxage=60, stale-while-revalidate=120';
    send(res, 200, {
      game: {
        id, state: st.state, period: st.period, display: st.display, detail: st.detail, remaining: feed.remaining,
        score: { away: away && away.score !== null ? away.score : g.away_score, home: home && home.score !== null ? home.score : g.home_score },
      },
      players, source: 'espn', updatedAt: new Date().toISOString(),
    }, cache);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
}
