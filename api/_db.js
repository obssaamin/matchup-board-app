import pg from 'pg';

let pool;
export function db() {
  if (!pool) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    // One connection per serverless instance. Use Neon's pooled connection string.
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, idleTimeoutMillis: 10000, connectionTimeoutMillis: 15000 });
  }
  return pool;
}

// Short shared cache so repeat visits do not wake the Neon compute every time.
export function send(res, status, body, cache = 's-maxage=60, stale-while-revalidate=300') {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', status === 200 ? cache : 'no-store');
  res.end(JSON.stringify(body));
}

export function params(req) {
  return new URL(req.url, 'http://localhost').searchParams;
}

export const team = (r, p) => ({ abbr: r[`${p}_abbr`], name: r[`${p}_name`], nick: r[`${p}_nick`], color: r[`${p}_color`] });

export const STATUS_SQL = `case
  when g.away_score is not null and g.home_score is not null then 'final'
  when now() >= g.kickoff and now() < g.kickoff + interval '5 hours' then 'live'
  when now() >= g.kickoff then 'final'
  else 'upcoming' end`;

const r1 = (n) => Math.round(n * 10) / 10;

// Betting market for a game row that has spread_line / total_line (nflverse: spread_line > 0 means the HOME team is favored).
export function market(r) {
  if (r.spread_line === null || r.spread_line === undefined || r.total_line === null || r.total_line === undefined) return null;
  const spread = Number(r.spread_line), total = Number(r.total_line);
  const favorite = spread > 0 ? r.h_abbr : spread < 0 ? r.a_abbr : null;
  return {
    spread, total, favorite,
    line: favorite ? `${favorite} -${Math.abs(spread).toFixed(1)}` : 'Pick',
    implied: { home: r1(total / 2 + spread / 2), away: r1(total / 2 - spread / 2) },
    moneyline: { home: r.home_moneyline, away: r.away_moneyline },
    roof: r.roof || null, temp: r.temp, wind: r.wind,
  };
}

// The first week that still has a game to play or finish.
export async function weekList(pool, season) {
  const weeks = (await pool.query(
    `select week, min(kickoff) as first, max(kickoff) as last, max(game_type) as type,
            bool_and(kickoff + interval '4 hours' < now()) as done
       from games where season = $1 group by week order by week`, [season])).rows;
  const currentWeek = weeks.length ? (weeks.find((w) => !w.done) || weeks[weeks.length - 1]).week : null;
  return { weeks, currentWeek };
}

export async function latestSeason(pool) {
  return (await pool.query('select max(season) as s from games')).rows[0].s;
}
