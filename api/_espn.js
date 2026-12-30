// ESPN's public game feed, used only for live stats (nflverse updates overnight, so it cannot show a game in progress).
// This is an unofficial API. Parsing is kept here, with no network or database, so it can be tested on its own
// (see tests/espn.test.mjs) and checked against a real game with `npm run check:live -- <espn event id>`.
const HOSTS = ['https://site.api.espn.com', 'https://site.web.api.espn.com'];
const PATH = '/apis/site/v2/sports/football/nfl';

export async function espnJson(path, { timeoutMs = 8000, fetchImpl = globalThis.fetch } = {}) {
  let lastErr;
  for (const host of HOSTS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetchImpl(host + PATH + path, { signal: ctrl.signal, headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error(`ESPN responded ${r.status}`);
      return await r.json();
    } catch (e) {
      lastErr = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('ESPN unreachable');
}
export const fetchSummary = (eventId, opts) => espnJson(`/summary?event=${encodeURIComponent(eventId)}`, opts);
export const fetchScoreboard = (opts) => espnJson('/scoreboard', opts);

const num = (v) => {
  const n = parseFloat(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const clockSeconds = (display) => {
  const m = /^(\d+):(\d{2})/.exec(String(display ?? ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

// ---- game state ---------------------------------------------------------------------------------
export function parseStatus(st) {
  if (!st) return { state: null, period: null, clock: null, display: null, detail: null, name: null };
  const type = st.type || {};
  const state = type.state || (type.completed ? 'post' : null);
  const clock = typeof st.clock === 'number' ? st.clock : clockSeconds(st.displayClock);
  return {
    state, period: st.period ?? null, clock, display: st.displayClock ?? null,
    detail: type.detail || type.shortDetail || type.description || null, name: type.name || null,
  };
}

// Seconds of regulation left. Overtime counts only what is on the clock. Unknown stays null, so nothing is guessed.
export function remainingSeconds({ state, period, clock }) {
  if (state === 'post') return 0;
  if (state === 'pre') return 3600;
  if (state !== 'in' || period == null || clock == null) return null;
  return period <= 4 ? (4 - period) * 900 + clock : clock;
}

// ---- boxscore -----------------------------------------------------------------------------------
// Each category lists its columns in `labels`; values are read by label so a different column order cannot shift them.
const CATEGORIES = {
  passing: (g) => ({ key: 'pass', val: (() => { const [c, a] = String(g('C/ATT') ?? '').split('/'); return { cmp: num(c), att: num(a), yds: num(g('YDS')), td: num(g('TD')), int: num(g('INT')) }; })() }),
  rushing: (g) => ({ key: 'rush', val: { car: num(g('CAR')), yds: num(g('YDS')), td: num(g('TD')) } }),
  receiving: (g) => ({ key: 'rec', val: { rec: num(g('REC')), tgt: num(g('TGTS')), yds: num(g('YDS')), td: num(g('TD')) } }),
  fumbles: (g) => ({ key: 'fum', val: { fum: num(g('FUM')), lost: num(g('LOST')) } }),
};

export function parseSummary(json) {
  const comp = json?.header?.competitions?.[0] || json?.competitions?.[0] || null;
  const status = parseStatus(comp?.status || json?.header?.status);
  const teams = (comp?.competitors || []).map((c) => ({
    espnId: String(c.team?.id ?? c.id ?? ''), abbr: c.team?.abbreviation || null, homeAway: c.homeAway || null, score: c.score === undefined ? null : num(c.score),
  }));
  const homeAwayOf = Object.fromEntries(teams.map((t) => [t.espnId, t.homeAway]));

  const players = {};
  for (const side of json?.boxscore?.players || []) {
    const teamId = String(side.team?.id ?? '');
    for (const cat of side.statistics || []) {
      const handler = CATEGORIES[String(cat.name || '').toLowerCase()];
      if (!handler) continue;
      const idx = Object.fromEntries((cat.labels || []).map((l, i) => [String(l).toUpperCase(), i]));
      for (const a of cat.athletes || []) {
        const id = String(a.athlete?.id ?? '');
        if (!id) continue;
        const stats = a.stats || [];
        const { key, val } = handler((label) => stats[idx[label.toUpperCase()]]);
        const rec = (players[id] ||= { espnId: id, name: a.athlete.displayName || a.athlete.shortName || id, teamEspnId: teamId, homeAway: homeAwayOf[teamId] || null, stats: {} });
        rec.stats[key] = val;
      }
    }
  }
  return { status, remaining: remainingSeconds(status), teams, players: Object.values(players) };
}

const r2 = (n) => Math.round(n * 100) / 100;
// Standard PPR. Two-point conversions are not in the boxscore, so a live number can be 2 points low after one.
export function pprOf(s = {}) {
  const p = s.pass || {}, r = s.rush || {}, c = s.rec || {}, f = s.fum || {};
  return r2(0.04 * (p.yds || 0) + 4 * (p.td || 0) - 2 * (p.int || 0) + 0.1 * (r.yds || 0) + 6 * (r.td || 0)
    + (c.rec || 0) + 0.1 * (c.yds || 0) + 6 * (c.td || 0) - 2 * (f.lost || 0));
}

export const normName = (s) => String(s || '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, '').replace(/[^a-z]/g, '');

// ---- scoreboard (all games this week) -----------------------------------------------------------
export function parseScoreboard(json) {
  return (json?.events || []).map((ev) => {
    const comp = ev.competitions?.[0] || {};
    const status = parseStatus(ev.status || comp.status);
    const side = (ha) => { const c = (comp.competitors || []).find((x) => x.homeAway === ha); return c ? { abbr: c.team?.abbreviation || null, score: c.score === undefined ? null : num(c.score) } : null; };
    return { espnId: String(ev.id), status, home: side('home'), away: side('away') };
  });
}
