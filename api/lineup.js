import { db, send, params, weekList, latestSeason, STATUS_SQL } from './_db.js';
import { sleeperJson, SleeperError } from './_sleeper.js';
import { scoringOf, leaguePoints, slotsOf, alertsFor, winChance, record } from './_lineup.js';

// GET /api/lineup?user=<sleeper username>              -> the user's leagues this season
// GET /api/lineup?league=<id>[&roster=<n>][&week=<n>]  -> the league's teams; with a roster, that team's lineup:
//     starters and bench with our projection (in the league's scoring), matchup rating, injury, game and live points,
//     the opponent's lineup, projected totals and win chance, and alerts (Out or bye starters, empty slots, better
//     bench options). Live points come from Sleeper itself, so they use the league's exact scoring.
const USER = /^\w{1,40}$/, LEAGUE = /^\d{1,20}$/, ROSTER = /^\d{1,3}$/;
const OUT = new Set(['Out', 'IR', 'PUP', 'Sus', 'NA']);
const GAME_HOURS = 3.2;
const r1 = (n) => Math.round(n * 10) / 10;

// The Sleeper id mapping arrives with the sync (sync/sleeper.py). Until the first sync after an upgrade it may be
// missing or empty; say so plainly instead of failing with a database error.
class NotLoaded extends Error {}
const NOT_LOADED = "Sleeper player data isn't loaded yet. It arrives with the next data sync (or run the Sync NFL data workflow now). Try again after that.";
async function sleeperPlayers(pool, ids) {
  let rows;
  try {
    rows = (await pool.query('select sleeper_id, gsis_id, full_name, position, team, injury_status from sleeper_players where sleeper_id = any($1)', [ids])).rows;
  } catch (e) {
    if (e.code === '42P01') throw new NotLoaded();        // undefined_table
    throw e;
  }
  if (!rows.length && !(await pool.query('select exists (select 1 from sleeper_players) as any')).rows[0].any) throw new NotLoaded();
  return rows;
}

export default async function handler(req, res) {
  const q = params(req);
  const user = q.get('user'), league = q.get('league'), roster = q.get('roster'), wk = q.get('week');
  if (user === null && league === null) return send(res, 400, { error: 'user or league is required' });
  if (user !== null && !USER.test(user)) return send(res, 400, { error: 'That is not a valid Sleeper username.' });
  if (league !== null && !LEAGUE.test(league)) return send(res, 400, { error: 'That is not a valid Sleeper league id.' });
  if (roster !== null && !ROSTER.test(roster)) return send(res, 400, { error: 'roster must be a number' });
  try {
    const pool = db();
    const season = await latestSeason(pool);
    if (user !== null) return await leagues(res, user, season);
    return await lineup(res, pool, season, league, roster === null ? null : Number(roster), wk);
  } catch (e) {
    if (e instanceof SleeperError) return send(res, 502, { error: `${e.message}. Try again in a moment.` });
    if (e instanceof NotLoaded) return send(res, 503, { error: NOT_LOADED });
    console.error(e);
    send(res, 500, { error: 'Could not load the lineup.' });
  }
}

async function leagues(res, username, season) {
  const u = await sleeperJson(`/user/${encodeURIComponent(username)}`);
  if (!u || !u.user_id) return send(res, 404, { error: `No Sleeper user named ${username}.` });
  const list = (await sleeperJson(`/user/${u.user_id}/leagues/nfl/${season}`)) || [];
  send(res, 200, {
    season, user: { id: String(u.user_id), name: u.display_name || u.username || username, avatar: u.avatar || null },
    leagues: list.map((l) => ({ id: String(l.league_id), name: l.name, teams: l.total_rosters, status: l.status, scoring: scoringOf(l.scoring_settings).label })),
  }, 's-maxage=300, stale-while-revalidate=600');
}

async function lineup(res, pool, season, leagueId, rosterId, wk) {
  const { currentWeek } = await weekList(pool, season);
  const week = Number.isInteger(Number(wk)) && Number(wk) >= 1 && Number(wk) <= 22 ? Number(wk) : currentWeek;
  const [lg, rosters, users, matchups] = await Promise.all([
    sleeperJson(`/league/${leagueId}`), sleeperJson(`/league/${leagueId}/rosters`), sleeperJson(`/league/${leagueId}/users`),
    sleeperJson(`/league/${leagueId}/matchups/${week}`),
  ]);
  if (!lg || !lg.league_id) return send(res, 404, { error: 'League not found on Sleeper.' });
  const scoring = scoringOf(lg.scoring_settings);
  const slots = slotsOf(lg.roster_positions);
  const userBy = Object.fromEntries((users || []).map((u) => [String(u.user_id), u]));
  const teamName = (r) => { const u = userBy[String(r.owner_id)]; return (u && u.metadata && u.metadata.team_name) || (u && u.display_name) || `Team ${r.roster_id}`; };
  const teams = (rosters || []).map((r) => ({ rosterId: r.roster_id, name: teamName(r), owner: userBy[String(r.owner_id)]?.display_name || null,
    ownerId: r.owner_id ? String(r.owner_id) : null, record: record(r.settings) }));
  const base = { league: { id: String(lg.league_id), name: lg.name, season: lg.season, scoring, slots }, week, teams };
  const mine = rosterId === null ? null : (rosters || []).find((r) => r.roster_id === rosterId);
  if (rosterId !== null && !mine) return send(res, 404, { error: 'That team is not in this league.' });
  if (!mine) return send(res, 200, base, 's-maxage=120, stale-while-revalidate=300');

  const myMatch = (matchups || []).find((m) => m.roster_id === rosterId);
  const oppMatch = myMatch && myMatch.matchup_id != null ? (matchups || []).find((m) => m.matchup_id === myMatch.matchup_id && m.roster_id !== rosterId) : null;
  const opp = oppMatch ? (rosters || []).find((r) => r.roster_id === oppMatch.roster_id) : null;

  // ---- everything we know about every player on both rosters
  const ids = [...new Set([mine, opp].filter(Boolean).flatMap((r) => [...(r.players || []), ...(r.starters || [])]).filter((x) => x && x !== '0').map(String))];
  const sp = ids.length ? await sleeperPlayers(pool, ids) : [];
  const bySleeper = Object.fromEntries(sp.map((r) => [r.sleeper_id, r]));
  const ours = [...new Set(sp.map((r) => r.gsis_id).filter(Boolean))];
  const [proj, games, inj, known] = await Promise.all([
    ours.length ? pool.query(
      `select pr.player_id, pr.grp, pr.proj_ppr, pr.floor_ppr, pr.ceil_ppr, pr.proj, pr.drivers
         from projections pr join games g on g.game_id = pr.game_id
        where g.season = $1 and g.week = $2 and pr.player_id = any($3)`, [season, week, ours]) : { rows: [] },
    pool.query(`select g.game_id, g.kickoff, g.home_team, g.away_team, ${STATUS_SQL} as status from games g where g.season = $1 and g.week = $2`, [season, week]),
    ours.length ? pool.query('select player_id, status from injuries where season = $1 and week = $2 and player_id = any($3)', [season, week, ours]) : { rows: [] },
    ours.length ? pool.query('select player_id from players where player_id = any($1)', [ours]) : { rows: [] },
  ]);
  const projBy = Object.fromEntries(proj.rows.map((r) => [r.player_id, r]));
  const injBy = Object.fromEntries(inj.rows.map((r) => [r.player_id, r.status]));
  const linkable = new Set(known.rows.map((r) => r.player_id));
  const gameOf = {};
  for (const g of games.rows) { gameOf[g.home_team] = { g, opp: g.away_team, away: false }; gameOf[g.away_team] = { g, opp: g.home_team, away: true }; }
  const weekHasGames = games.rows.length > 0;
  const now = Date.now();

  const player = (sid, slot, points) => {
    if (!sid || sid === '0') return { slot, empty: true };
    const s = bySleeper[String(sid)] || null;
    const gsis = s && s.gsis_id;
    const p = gsis ? projBy[gsis] : null;
    const grp = p ? p.grp : s && s.position === 'DEF' ? 'DST' : s ? s.position : null;
    const gm = s && s.team ? gameOf[s.team] : null;
    const status = gm ? gm.g.status : null;
    const injury = (gsis && injBy[gsis]) || (s && s.injury_status) || null;
    const proj = p ? leaguePoints(Number(p.proj_ppr), p.proj, grp, scoring) : null;
    const shift = p ? proj - Number(p.proj_ppr) : 0;
    const live = points && points[String(sid)] !== undefined ? r1(Number(points[String(sid)])) : null;
    const rating = p && p.drivers && typeof p.drivers.rating === 'number' ? p.drivers.rating : null;
    return {
      slot, sleeperId: String(sid), id: gsis && linkable.has(gsis) ? gsis : null, name: s ? s.full_name || 'Unknown player' : 'Unknown player',
      pos: s ? s.position : null, team: s ? s.team : null, opp: gm ? gm.opp : null, away: gm ? gm.away : null,
      game: gm ? { id: gm.g.game_id, kickoff: gm.g.kickoff, status } : null,
      proj, floor: p ? r1(Math.max(0, Number(p.floor_ppr) + shift)) : null, ceil: p ? r1(Number(p.ceil_ppr) + shift) : null,
      rating, injury, out: !!injury && OUT.has(injury), bye: !!(s && s.team && weekHasGames && !gm),
      locked: status === 'live' || status === 'final' || !!(gm && new Date(gm.g.kickoff).getTime() <= now), live,
    };
  };
  const side = (r, m) => {
    if (!r) return null;
    const points = m && m.players_points ? m.players_points : null;
    const starters = slots.map((slot, i) => player((r.starters || [])[i], slot, points));
    const on = new Set((r.starters || []).map(String));
    const reserve = new Set((r.reserve || []).map(String));
    const bench = (r.players || []).map(String).filter((x) => !on.has(x)).map((x) => ({ ...player(x, reserve.has(x) ? 'IR' : 'BN', points) }))
      .sort((a, b) => (b.proj ?? -1) - (a.proj ?? -1));
    const t = teams.find((x) => x.rosterId === r.roster_id);
    return { ...t, points: m && typeof m.points === 'number' ? r1(m.points) : null, starters, bench, ...finalOf(starters, now) };
  };
  const team = side(mine, myMatch), opponent = side(opp, oppMatch);
  const totals = { proj: sumProj(team.starters), live: team.points, projectedFinal: team.projectedFinal,
    oppProj: opponent ? sumProj(opponent.starters) : null, oppLive: opponent ? opponent.points : null, oppProjectedFinal: opponent ? opponent.projectedFinal : null,
    winChance: opponent ? winChance(team.projectedFinal, team.sd, opponent.projectedFinal, opponent.sd) : null };
  for (const s of [team, opponent]) if (s) { delete s.sd; }
  const anyLive = [...team.starters, ...(opponent ? opponent.starters : [])].some((p) => p.game && p.game.status === 'live');
  send(res, 200, { ...base, team, opponent, totals, alerts: alertsFor(team.starters, team.bench.filter((p) => p.slot === 'BN')) },
    anyLive ? 's-maxage=30, stale-while-revalidate=60' : 's-maxage=120, stale-while-revalidate=300');
}

const sumProj = (ps) => r1(ps.reduce((t, p) => t + (p.empty || p.out ? 0 : p.proj || 0), 0));

// Projected final and its spread: final games count what was scored, games in play add the projection for the share of
// the game left (estimated from the kickoff time), and games to come count the projection.
function finalOf(starters, now) {
  let total = 0, varSum = 0;
  for (const p of starters) {
    if (p.empty) continue;
    const proj = p.out ? 0 : p.proj || 0;
    const sd = p.ceil !== null && p.floor !== null ? (p.ceil - p.floor) / 1.9 : 0;
    const st = p.game ? p.game.status : null;
    if (st === 'final') total += p.live || 0;
    else if (st === 'live') {
      const left = Math.max(0, 1 - (now - new Date(p.game.kickoff).getTime()) / (GAME_HOURS * 3600e3));
      total += (p.live || 0) + proj * left; varSum += sd * sd * left;
    } else { total += proj; varSum += sd * sd; }
  }
  return { projectedFinal: r1(total), sd: Math.sqrt(varSum) };
}
