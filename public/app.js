(function () {
'use strict';

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ICON = {
  chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg>',
  swap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4L3 8l4 4"/><path d="M3 8h13"/><path d="M17 20l4-4-4-4"/><path d="M21 16H8"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};
const f1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
const avg = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const R = Math.round;
const dfmt = (t, o) => new Date(t).toLocaleDateString(undefined, o);
const tfmt = (t) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

function ink(hex) {
  const n = parseInt((hex || '#555555').slice(1), 16);
  const lum = (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return lum > 0.58 ? '#0A1120' : '#FFFFFF';
}
const logo = (t, sm) => `<span class="logo${sm ? ' sm' : ''}" style="--c:${esc(t.color || '#445')};--ink:${ink(t.color)}">${esc(t.abbr)}</span>`;

// Matchup rating: 0 to 10, where 10 is the easiest matchup (best for the player).
const rcls = (r) => (r === null || r === undefined ? 'none' : r <= 3.4 ? 'hard' : r >= 5.0 ? 'easy' : 'mid');
const rword = (r) => (r <= 3.4 ? 'Hard' : r >= 5.0 ? 'Favorable' : 'Even');
const pill = (r) => `<span class="pill ${rcls(r)}">${r === null || r === undefined ? '–' : f1(r)}</span>`;

// Pill plus a ten-segment gauge, for rows where there is room (projection lists).
const rating = (r) => `<span class="rt">${pill(r)}${r === null || r === undefined ? '' : `<span class="gauge ${rcls(r)}" aria-hidden="true"><i style="width:${Math.max(0, Math.min(10, r)) * 10}%"></i></span>`}</span>`;

async function api(path) {
  const r = await fetch(path, { headers: { accept: 'application/json' } });
  let body = null;
  try { body = await r.json(); } catch { /* not json */ }
  if (!r.ok) throw new Error((body && body.error) || `Request failed (${r.status})`);
  return body;
}

/* ---------- saved responses ---------- */
// The last good response for each screen is kept in localStorage, so a return visit draws at once and refreshes behind
// it. Storage can be full, blocked or missing (private modes, embedded views): every access is wrapped, and the app then
// simply loads from the network as before. Live data (scores, live stats) is never saved.
const SAVE_PREFIX = 'mb:v1:', SAVE_MAX = 25;
function saved(path) {
  try { const raw = localStorage.getItem(SAVE_PREFIX + path); return raw ? JSON.parse(raw).body : null; } catch { return null; }
}
function save(path, body) {
  try {
    const keys = JSON.parse(localStorage.getItem(SAVE_PREFIX + 'keys') || '[]').filter((k) => k !== path);
    keys.unshift(path);
    for (const old of keys.splice(SAVE_MAX)) localStorage.removeItem(SAVE_PREFIX + old);
    localStorage.setItem(SAVE_PREFIX + path, JSON.stringify({ at: Date.now(), body }));
    localStorage.setItem(SAVE_PREFIX + 'keys', JSON.stringify(keys));
  } catch { /* full or blocked: carry on without saving */ }
}
// Small preferences (last tab, chosen side per game), with the same care for blocked storage.
function pref(key) { try { return JSON.parse(localStorage.getItem('mb:pref:' + key)); } catch { return null; } }
function setPref(key, value) { try { localStorage.setItem('mb:pref:' + key, JSON.stringify(value)); } catch { /* blocked */ } }
const SIDES_MAX = 50;
function rememberSide(gid, swapped) {
  const sides = (pref('sides') || []).filter((g) => g !== gid);
  if (swapped) sides.unshift(gid);
  setPref('sides', sides.slice(0, SIDES_MAX));
}
function forgetSaved(prefix) {
  try {
    const keys = JSON.parse(localStorage.getItem(SAVE_PREFIX + 'keys') || '[]');
    for (const k of keys.filter((k) => k.startsWith(prefix))) localStorage.removeItem(SAVE_PREFIX + k);
    localStorage.setItem(SAVE_PREFIX + 'keys', JSON.stringify(keys.filter((k) => !k.startsWith(prefix))));
  } catch { /* blocked */ }
}
const staleText = (e) => `Showing saved data. Could not refresh (${e.message}).`;

/* ---------- skeletons ---------- */
const bars = (n, cls) => Array.from({ length: n }, () => `<div class="${cls}"></div>`).join('');
const skeleton = (label, body) => `<div class="skel" aria-busy="true" aria-label="${esc(label)}" role="status">${body}</div>`;
const homeSkeleton = () => skeleton('Loading games', `<div class="skel-h"></div><div class="skel-day"></div>${bars(4, 'skel-game')}`);
const listSkeleton = (label, n = 9) => skeleton(label, `<div class="skel-h"></div>${bars(n, 'skel-row')}`);
const rowsSkeleton = (label, n = 9) => skeleton(label, bars(n, 'skel-row'));

/* ---------- state ---------- */
const state = { view: 'home', gid: null, tab: 'matchup', swapped: false, sheet: null,
  home: null, match: null, status: null, loading: false, error: null,
  refreshing: false, staleNote: null, scores: {}, live: null, livePos: 'ALL', proj: { data: null, week: null, pos: 'ALL', q: '', loading: false, error: null } };
const $screen = document.getElementById('screen');
const $sheet = document.getElementById('sheet');
let token = 0; // ignore responses from navigations that have been replaced

/* ---------- loading ---------- */
// Draws the saved copy of `path` at once (if any) and then the fresh one. `set(data)` stores a response in state.
// Returns false if a newer navigation replaced this one, so the caller stops.
async function fetchInto(path, set, clear) {
  const t = ++token, copy = saved(path);
  state.error = null; state.staleNote = null;
  if (copy) { set(copy); state.loading = false; state.refreshing = true; } else { clear(); state.loading = true; state.refreshing = false; }
  render(true);
  try {
    const data = await api(path);
    if (t !== token) return false;
    save(path, data); set(data);
  } catch (e) {
    if (t !== token) return false;
    if (copy) state.staleNote = staleText(e); else state.error = e.message;
  }
  state.loading = false; state.refreshing = false; render(!copy);
  return true;
}

async function loadHome(week) {
  const ok = await fetchInto('/api/games' + (week ? `?week=${week}` : ''), (d) => { state.home = d; }, () => { state.home = null; });
  if (!ok) return;
  if (state.home && state.home.games.some((g) => g.status === 'live')) loadScores(); else scheduleScores();
}
async function loadMatch(id) {
  const ok = await fetchInto('/api/match?game=' + encodeURIComponent(id), (d) => { state.match = d; }, () => { state.match = null; });
  if (!ok) return;
  if (state.tab === 'live' && state.match) loadLive(false);
}
async function loadPlayer(id, week) {
  await fetchInto(`/api/player?id=${encodeURIComponent(id)}${week ? '&week=' + encodeURIComponent(week) : ''}`, (d) => { state.player = d; }, () => { state.player = null; });
}
async function loadStatus() {
  try { state.status = await api('/api/status'); } catch { state.status = { error: true }; }
  if (state.view === 'prefs' || state.view === 'home') render(false);
}

const TABS = ['matchup', 'proj', 'live', 'stats', 'analysis'];
function route() {
  const h = decodeURIComponent(location.hash.slice(1) || 'home');
  state.sheet = null; state.refreshing = false; state.staleNote = null; stopLive(); clearTimeout(scoreTimer); clearTimeout(lineupTimer);
  if (h.startsWith('game/')) {
    const [id, tab] = h.slice(5).split('/');
    if (state.gid !== id) {
      state.gid = id;
      state.tab = TABS.includes(pref('tab')) ? pref('tab') : 'matchup';      // open where the last game was left
      state.swapped = (pref('sides') || []).includes(id);
    }
    if (TABS.includes(tab)) state.tab = tab;
    state.view = 'game'; loadMatch(id);
  } else if (h === 'prefs') {
    state.view = 'prefs'; token++; state.loading = false; state.error = null; render(true); loadStatus();
  } else if (h.startsWith('player/')) {
    const [id, week] = h.slice(7).split('/');
    state.view = 'player'; loadPlayer(id, week);
  } else if (h === 'lineup') {
    state.view = 'lineup'; loadLineup();
  } else if (h === 'proj') {
    state.view = 'proj';
    if (state.proj.data) { token++; render(true); $screen.scrollTop = state.proj.scroll || 0; } else loadProj();
  } else {
    state.view = 'home';
    if (state.home) { token++; state.loading = false; state.error = null; render(true); scheduleScores(); } else loadHome();
  }
}

/* ---------- live data: scores, live fantasy stats, projections hub ---------- */
let scoreTimer = null, liveTimer = null;
async function loadScores() {
  try { state.scores = (await api('/api/scores')).games || {}; } catch { /* the home screen works without live scores */ }
  if (state.view === 'home') render(false);
  scheduleScores();
}
function scheduleScores() {
  clearTimeout(scoreTimer);
  if (state.view !== 'home' || !state.home) return;
  const live = state.home.games.some((g) => g.status === 'live') || Object.values(state.scores).some((x) => x.state === 'in');
  if (live) scoreTimer = setTimeout(() => (document.hidden ? scheduleScores() : loadScores()), 30000);
}

// Change the game tab: remembered for the next game, kept in the address (replacing, so Back still leaves the game).
function setTab(tab, focus) {
  if (!TABS.includes(tab) || state.view !== 'game') return;
  state.tab = tab;
  setPref('tab', tab);
  try { history.replaceState(null, '', `#game/${encodeURIComponent(state.gid)}/${tab}`); } catch { /* sandboxed */ }
  render(false);
  if (tab === 'live') loadLive(!!(state.live && state.live.gid === state.gid && state.live.data)); else stopLive();
  if (focus) { const b = $screen.querySelector(`[role="tab"][data-tab="${tab}"]`); if (b) b.focus(); }
}

function stopLive() { clearTimeout(liveTimer); liveTimer = null; }
// What moved since the previous refresh: player key -> points gained, and each team's score change.
const liveKey = (p) => p.id || `espn:${p.espnId}`;
function liveChanges(prev, next) {
  const before = new Map(prev.players.map((p) => [liveKey(p), p.ppr]));
  const players = new Map();
  for (const p of next.players) {
    const was = before.get(liveKey(p));
    const d = was === undefined ? 0 : Math.round((p.ppr - was) * 10) / 10;
    if (Math.abs(d) >= 0.1) players.set(liveKey(p), d);
  }
  const ps = prev.game.score || {}, ns = next.game.score || {};
  const team = (k) => (ps[k] != null && ns[k] != null ? ns[k] - ps[k] : 0);
  return { players, away: team('away'), home: team('home') };
}
const signed = (d) => (d > 0 ? '+' : '\u2212') + f1(Math.abs(d));
const BUMP_MS = 2500;
function announce(text) { const el = document.getElementById('announce'); if (el && text) el.textContent = text; }

async function loadLive(silent) {
  const gid = state.gid;
  if (!silent || !state.live || state.live.gid !== gid) { state.live = { gid, data: null, error: null, loading: true, at: null }; render(false); }
  else state.live = { ...state.live, loading: true };
  const prev = state.live.data;
  try {
    const data = await api('/api/live?game=' + encodeURIComponent(gid));
    if (state.gid !== gid) return;
    const changes = prev ? liveChanges(prev, data) : null;
    const moved = changes && (changes.players.size || changes.away || changes.home);
    state.live = { gid, data, error: null, loading: false, at: Date.now(), changes: moved ? changes : null, bumpUntil: moved ? Date.now() + BUMP_MS : 0 };
    if (moved) {
      const names = new Map(data.players.map((p) => [liveKey(p), p.name]));
      announce([...changes.players].filter(([, d]) => d > 0).map(([k, d]) => `${names.get(k)} ${signed(d)}`)
        .concat(changes.away ? [`${data.game && state.match ? state.match.game.away.abbr : 'Away'} ${signed(changes.away)}`] : [],
          changes.home ? [`${data.game && state.match ? state.match.game.home.abbr : 'Home'} ${signed(changes.home)}`] : []).join(', '));
      const mark = state.live;
      setTimeout(() => { if (state.live === mark && state.view === 'game' && state.tab === 'live') render(false); }, BUMP_MS + 50);
    }
  } catch (e) {
    if (state.gid !== gid) return;
    state.live = { ...state.live, gid, error: e.message, loading: false };   // keep the last good numbers on screen
  }
  if (state.view === 'game' && state.tab === 'live' && state.gid === gid) render(false);
  scheduleLive();
}
function scheduleLive() {
  stopLive();
  if (state.view !== 'game' || state.tab !== 'live') return;
  const st = state.live && state.live.data && state.live.data.game.state;
  if (st === 'post') return;
  liveTimer = setTimeout(() => (document.hidden ? scheduleLive() : loadLive(true)), st === 'in' ? 15000 : 60000);
}

async function loadProj() {
  const t = ++token, P = state.proj;
  const path = '/api/projections' + (P.week ? `?week=${P.week}` : '');
  const copy = saved(path);
  P.error = null; state.staleNote = null;
  if (copy) { P.data = copy; P.loading = false; state.refreshing = true; } else { P.loading = true; state.refreshing = false; }
  render(!P.data);
  try {
    const data = await api(path);
    if (t !== token) return;
    save(path, data); P.data = data; P.week = data.week;
  } catch (e) {
    if (t !== token) return;
    if (copy) state.staleNote = staleText(e); else P.error = e.message;
  }
  P.loading = false; state.refreshing = false; render(false);
}

/* ---------- views ---------- */
function stateBox(title, body, retry) {
  return `<div class="state"><h2>${esc(title)}</h2><p>${esc(body)}</p>${retry ? `<button data-retry="${retry === true ? '' : esc(retry)}">Try again</button>` : ''}</div>`;
}
const staleNote = () => (state.staleNote ? `<p class="stale-note" role="status">${esc(state.staleNote)}</p>` : '');
const loadingBox = (what) => `<div class="state"><span class="spin"></span>${esc(what)}</div>`;

function weekLabel(w) {
  const names = { WC: 'Wild Card', DIV: 'Divisional', CON: 'Conference Championships', SB: 'Super Bowl' };
  return w.type && w.type !== 'REG' ? (names[w.type] || w.type) : `Week ${w.week}`;
}

function homeView() {
  if (state.error) return stateBox('Could not load games', state.error, true);
  const d = state.home;
  if (!d) return homeSkeleton();
  if (!d.weeks.length) return stateBox('No games yet', 'The database is empty. Run the sync job (see the README) and reload.');
  const cur = d.weeks.find((w) => w.week === d.week) || d.weeks[0];
  const range = dfmt(cur.first, { month: 'short', day: 'numeric' }) + ' to ' + dfmt(cur.last, { month: 'short', day: 'numeric' });
  const opts = d.weeks.map((w) => `<option value="${w.week}"${w.week === d.week ? ' selected' : ''}>${esc(weekLabel(w))}${w.week === d.currentWeek ? ' · This week' : ''}</option>`).join('');
  const groups = [];
  for (const g of d.games) {
    const key = dfmt(g.kickoff, { weekday: 'long', month: 'short', day: 'numeric' });
    let grp = groups.find((x) => x.key === key);
    if (!grp) groups.push((grp = { key, list: [] }));
    grp.list.push(g);
  }
  const qtr = (lv) => (lv.period > 4 ? 'OT' : 'Q' + lv.period) + (lv.display ? ' ' + lv.display : '');
  const card = (g) => {
    const lv = state.scores[g.id];
    const fin = g.status === 'final' && g.away.score !== null;
    const useLv = !fin && lv && (lv.state === 'in' || lv.state === 'post') && lv.away !== null && lv.home !== null;
    const done = fin || (useLv && lv.state === 'post');
    const sa = useLv ? lv.away : g.away.score, sh = useLv ? lv.home : g.home.score;
    const show = fin || useLv;
    const row = (t, sc, other) => `<div class="tm${show ? (sc > other ? ' win' : done ? ' lose' : '') : ''}">${logo(t, true)}<span class="nm">${esc(t.name)}</span>${show ? `<span class="sc">${sc}</span>` : ''}</div>`;
    const mk = g.market;
    const meta = done ? `<div><b>Final</b>${tfmt(g.kickoff)}</div>`
      : useLv && lv.state === 'in' ? `<div><b class="live">${esc(qtr(lv))}</b>Live</div>`
      : g.status === 'live' ? `<div><b class="live">In progress</b>${tfmt(g.kickoff)}</div>`
      : `<div><b>${tfmt(g.kickoff)}</b>${mk ? `<span class="ln">${esc(mk.line)}</span><span class="ln">O/U ${mk.total}</span>` : `${esc(g.away.abbr)} @ ${esc(g.home.abbr)}`}</div>`;
    return `<a class="game" href="#game/${encodeURIComponent(g.id)}" aria-label="${esc(g.away.name)} at ${esc(g.home.name)}">
      <div class="teams">${row(g.away, sa, sh)}${row(g.home, sh, sa)}</div>
      <div class="meta">${meta}${ICON.chev}</div></a>`;
  };
  const updated = state.status && state.status.lastSync ? `Data updated ${ago(state.status.lastSync)}` : '';
  return `<div class="hhead"><div><h1>Games</h1><p>${esc(weekLabel(cur))} · ${range}</p></div>
    <label class="weeksel"><select id="week" aria-label="Select week">${opts}</select>${ICON.down}</label></div>
    ${staleNote()}
    ${groups.map((gr) => `<div class="day">${esc(gr.key)}</div><div class="games">${gr.list.map(card).join('')}</div>`).join('')}
    <div class="foot">${esc(updated)}</div>`;
}

function ago(t) {
  const m = Math.round((Date.now() - new Date(t).getTime()) / 60000);
  if (m < 2) return 'just now';
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 36 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/* ---- matchup data ---- */
function view(m) {
  const g = m.game;
  const away = g.away.abbr, home = g.home.abbr;
  const offT = state.swapped ? home : away, defT = state.swapped ? away : home;
  const off = m.teams[offT].off.filter((p) => p.starter), def = m.teams[defT].def;
  const all = [...off, ...def];
  const byId = Object.fromEntries([...m.teams[away].off, ...m.teams[away].def, ...m.teams[home].off, ...m.teams[home].def].map((p) => [p.id, p]));
  const info = { away: g.away, home: g.home };
  return { g, offT, defT, offTeam: info.away.abbr === offT ? g.away : g.home, defTeam: info.away.abbr === defT ? g.away : g.home,
    off, def, defStart: def.filter((p) => p.starter), all: [...off, ...def.filter((p) => p.starter)], byId, formation: m.teams[defT].formation,
    kicker: (m.teams[offT].st || []).filter((p) => p.grp === 'K'), dst: (m.teams[defT].st || []).filter((p) => p.grp === 'DST') };
}
const pickBy = (arr, pos) => arr.filter((p) => p.pos === pos).sort((a, b) => a.order - b.order);
function offenseRows(off) {
  const wr = pickBy(off, 'WR'), one = (p) => pickBy(off, p).slice(0, 1);
  // Drawn from the defense's side of the ball, so the offensive line is mirrored: RT sits across from LDE, LT from RDE.
  // WR1 stays on the left and WR2 on the right, across from the LCB and RCB they are rated against.
  return [one('RB'), one('QB'), [wr[0], ...one('TE'), ...['RT', 'RG', 'C', 'LG', 'LT'].flatMap(one), wr[2], wr[1]].filter(Boolean)];
}
function defenseRows(def, form) {
  const one = (p) => pickBy(def, p).slice(0, 1), many = (...ps) => ps.flatMap(one);
  return form === '3-4'
    ? [many('LDE', 'NT', 'RDE'), many('SLB', 'LILB', 'RILB', 'WLB'), many('LCB', 'FS', 'SS', 'RCB')]
    : [many('LDE', 'LDT', 'RDT', 'RDE'), many('SLB', 'MLB', 'WLB'), many('LCB', 'FS', 'SS', 'RCB')];
}

const side = (p) => (p.unit === 'off' ? 'off' : 'def');
// A player's photo sits over his initials, which stay visible if there is no photo or it fails to load.
// The originals are about 3400px wide, so ask the image host for a 320px copy (enough for a sharp 77px avatar).
function smallPhoto(url) {
  if (url.includes('static.www.nfl.com/')) return url.replace('/f_auto,q_auto/', '/f_auto,q_auto,w_320,c_limit/');
  return url.replace(/^https:\/\/a\.espncdn\.com(\/i\/headshots\/[^?]+)$/, 'https://a.espncdn.com/combiner/i?img=$1&w=320&h=233');
}
const face = (p) => {
  if (!p.photo) return '';
  const small = smallPhoto(p.photo);
  return `<img src="${esc(small)}"${small === p.photo ? '' : ` data-full="${esc(p.photo)}"`} alt="" loading="lazy" referrerpolicy="no-referrer">`;
};
function avatar(p, size, unit) {
  const ini = p.name.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase();
  const u = unit === 'off' ? 'off' : 'def';
  return `<span class="av" style="${size ? `--av:${size}px;` : ''}--ring:var(--${u});--glow:transparent">${esc(ini)}${face(p)}${p.injury ? `<i class="inj ${esc(p.injury.status.toLowerCase())}" title="${esc(p.injury.status)}"></i>` : ''}</span>`;
}
function playerBtn(p, unit) {
  const ini = p.name.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase();
  return `<button class="pl ${unit}" data-pid="${esc(p.id)}" aria-label="${esc(p.name)}, ${esc(p.pos)}, matchup rating ${p.rating === null ? 'not available' : f1(p.rating)}">
    <span class="av">${esc(ini)}${face(p)}${p.injury ? `<i class="inj ${esc(p.injury.status.toLowerCase())}"></i>` : ''}</span>
    <span class="nm">${esc(p.name)}</span><span class="ps">${esc(p.pos)}</span>${pill(p.rating)}</button>`;
}

function fieldView(v) {
  const rows = (arr, unit) => arr.map((row) => `<div class="prow">${row.map((p) => playerBtn(p, unit)).join('')}</div>`).join('');
  return `<div class="field"><div class="rows">${rows(offenseRows(v.off), 'off')}</div><div class="los">Line of scrimmage</div><div class="rows">${rows(defenseRows(v.defStart, v.formation), 'def')}</div></div>
  <div class="legend"><span style="--ring:var(--off)"><i></i>${esc(v.offTeam.nick)} offense</span><span style="--ring:var(--def)"><i></i>${esc(v.defTeam.nick)} defense${v.formation ? ` (${esc(v.formation)})` : ''}</span>
  <span class="scale">Easier<span class="bar"></span>Harder · 0.0 to 10.0</span></div>`;
}

/* ---- stat colors: green = good game, yellow = OK, red = poor. Only results that already happened are colored. ---- */
// Per-game cutoffs, meant to be tuned. up(g, y): green at g or more, yellow at y or more, else red.
// down(g, y): lower is better. plus(g, y): occasional plays (TDs, sacks, picks) are never red. bad(n): red at n or more.
const up = (g, y) => (v) => (v >= g ? 'good' : v >= y ? 'ok' : 'bad');
const down = (g, y) => (v) => (v <= g ? 'good' : v <= y ? 'ok' : 'bad');
const plus = (g, y = g) => (v) => (v >= g ? 'good' : v >= y && v > 0 ? 'ok' : '');
const bad = (n) => (v) => (v >= n ? 'bad' : '');
const FUM = bad(0.5), SNAP = up(75, 50), TD = plus(0.5, 0.25);
const RECEIVER = { car: null, ryd: plus(20, 10), rtd: TD, rectd: TD, fl: FUM, snap_pct: SNAP };
const GRADES = {
  QB: { rank: down(12, 24), car: null, cmp_pct: up(65, 58), pyd: up(250, 200), ptd: up(2, 1), int: down(0, 1), sk: down(1, 3), ryd: plus(30, 15), rtd: TD, fl: FUM, snap_pct: SNAP, ppr: up(18, 12) },
  RB: { car: up(15, 10), ryd: up(70, 40), ypc: up(4, 3), rtd: TD, tgt: up(4, 2), rec: up(3, 2), recyd: up(30, 15), rectd: TD, fl: FUM, snap_pct: up(60, 40), ppr: up(14, 8) },
  WR: { ...RECEIVER, ypt: up(8.5, 7), tgt: up(7, 4), rec: up(5, 3), recyd: up(70, 40), ay: up(80, 40), tgt_pct: up(22, 15), ppr: up(14, 8) },
  TE: { ...RECEIVER, ypt: up(8, 6.5), tgt: up(6, 3), rec: up(4, 2), recyd: up(50, 30), ay: up(50, 25), tgt_pct: up(18, 12), ppr: up(11, 6) },
  OL: { snap_pct: up(90, 70), tm_sk: down(1, 3), tm_ryd: up(120, 90) },
  DL: { tkl: up(4, 2), sck: plus(0.5, 0.25), qbh: plus(1, 0.5), tfl: plus(1, 0.5) },
  LB: { tkl: up(7, 4), tfl: plus(1, 0.5), sck: plus(0.5, 0.25), pd: plus(1, 0.5) },
  CB: { tkl: up(5, 3), pd: plus(1, 0.5), int: plus(0.5, 0.2), snap_pct: up(80, 60) },
  S: { tkl: up(6, 4), pd: plus(1, 0.5), int: plus(0.5, 0.2), ff: plus(0.5, 0.2) },
  K: { fg_pct: up(85, 70), long: plus(50, 40), xp_pct: up(100, 90), ppr: up(9, 6) },
  DST: { sck: up(3, 2), to: up(2, 1), pa: down(17, 24), ppr: up(8, 5) },
};
// Rates are worked out from their two parts; no attempts means no value (and no color).
const RATES = { ypc: ['ryd', 'car', 1], ypt: ['recyd', 'tgt', 1], cmp_pct: ['cmp', 'att', 100], fg_pct: ['fgm', 'fga', 100], xp_pct: ['xpm', 'xpa', 100] };
const statVal = (s, k) => { const r = RATES[k]; return r ? (s[r[1]] ? (r[2] * (s[r[0]] || 0)) / s[r[1]] : null) : s[k]; };
function grade(grp, key, v) {
  const rule = GRADES[grp] && GRADES[grp][key];
  if (!rule || v === null || v === undefined) return '';
  const c = rule(Math.round(v * 10) / 10); // grade the number as it is shown
  return c ? 'g-' + c : '';
}
const tint = (cls, text) => (cls ? `<span class="${cls}">${text}</span>` : text);
const GRADE_KEY = `<p class="gkey">${tint('g-good', 'Good')} \u00B7 ${tint('g-ok', 'OK')} \u00B7 ${tint('g-bad', 'Poor')} for the position, per game</p>`;

/* ---- stats ---- */
const N = (v, a) => (a ? Math.round((v || 0) * 10) / 10 : (v || 0));
const snapPct = (s) => (s.snap_pct === undefined ? '\u2013' : R(s.snap_pct) + '%');
const rate = (s, k) => { const v = statVal(s, k); return v === null || v === undefined ? '\u2013' : v.toFixed(1); };
const COLS = {
  QB: { k: ['cmp_pct', 'pyd', 'ptd', 'int', 'snap_pct', 'rank', 'sk', 'car', 'ryd', 'rtd'], h: ['CMP/ATT', 'YDS', 'TD', 'INT', 'SNAP%', 'QB RANK', 'SCK', 'CAR', 'RUSH YD', 'RUSH TD'],
    f: (s, a) => [`${R(s.cmp || 0)}/${R(s.att || 0)}`, R(s.pyd || 0), N(s.ptd, a), N(s.int, a), snapPct(s), s.rank ? R(s.rank) : '\u2013', N(s.sk, a), N(s.car, a), R(s.ryd || 0), N(s.rtd, a)] },
  RB: { k: ['car', 'ryd', 'ypc', 'rtd', 'snap_pct', 'rec', 'tgt', 'recyd', 'rectd'], h: ['CAR', 'YDS', 'YPC', 'TD', 'SNAP%', 'REC', 'TGT', 'REC YD', 'REC TD'],
    f: (s, a) => [N(s.car, a), R(s.ryd || 0), rate(s, 'ypc'), N(s.rtd, a), snapPct(s), N(s.rec, a), N(s.tgt, a), R(s.recyd || 0), N(s.rectd, a)] },
  WR: { k: ['rec', 'tgt', 'recyd', 'rectd', 'snap_pct', 'ypt'], h: ['REC', 'TGT', 'YDS', 'TD', 'SNAP%', 'YPT'],
    f: (s, a) => [N(s.rec, a), N(s.tgt, a), R(s.recyd || 0), N(s.rectd, a), snapPct(s), rate(s, 'ypt')] },
  TE: null,
  K: { k: ['fg_pct', 'long', 'xp_pct', 'ppr'], h: ['FG', 'LONG', 'XP', 'PTS'], f: (s, a) => [`${N(s.fgm, a)}/${N(s.fga, a)}`, N(s.long, a), `${N(s.xpm, a)}/${N(s.xpa, a)}`, N(s.ppr, a)] },
  DST: { k: ['sck', 'to', 'pa', 'ppr'], h: ['SACKS', 'TAKEAWAYS', 'PTS ALLOWED', 'PTS'], f: (s, a) => [N(s.sck, a), N(s.to, a), N(s.pa, a), N(s.ppr, a)] },
  OL: { k: ['snaps', 'snap_pct', 'tm_sk', 'tm_ryd'], h: ['SNAPS', 'SNAP%', 'TM SK', 'TM RUSH'], f: (s, a) => [R(s.snaps || 0), R(s.snap_pct || 0) + '%', N(s.tm_sk, a), R(s.tm_ryd || 0)] },
  DL: { k: ['tkl', 'sck', 'qbh', 'tfl'], h: ['TKL', 'SCK', 'QBH', 'TFL'], f: (s, a) => [N(s.tkl, a), N(s.sck, a), N(s.qbh, a), N(s.tfl, a)] },
  LB: { k: ['tkl', 'tfl', 'sck', 'pd'], h: ['TKL', 'TFL', 'SCK', 'PD'], f: (s, a) => [N(s.tkl, a), N(s.tfl, a), N(s.sck, a), N(s.pd, a)] },
  CB: { k: ['tkl', 'pd', 'int', 'snap_pct'], h: ['TKL', 'PD', 'INT', 'SNAP%'], f: (s, a) => [N(s.tkl, a), N(s.pd, a), N(s.int, a), R(s.snap_pct || 0) + '%'] },
  S: { k: ['tkl', 'pd', 'int', 'ff'], h: ['TKL', 'PD', 'INT', 'FF'], f: (s, a) => [N(s.tkl, a), N(s.pd, a), N(s.int, a), N(s.ff, a)] },
};
COLS.TE = COLS.WR;

function statsTable(p, limit) {
  const games = (p.games || []).slice(0, limit);
  const cols = COLS[p.grp];
  if (!games.length || !cols) return '<div class="empty">No earlier games this season.</div>';
  const keys = [...new Set(games.flatMap((g) => Object.keys(g.s)))];
  const mean = Object.fromEntries(keys.map((k) => [k, avg(games.map((g) => g.s[k] || 0))]));
  const cells = (s, a) => cols.f(s, a).map((x, i) => `<td class="${grade(p.grp, cols.k[i], statVal(s, cols.k[i]))}">${x}</td>`).join('');
  const rows = games.map((g) => `<tr><td>W${g.week} ${g.away ? '@' : 'vs'} ${esc(g.opp || '')}</td>${cells(g.s, false)}</tr>`).join('');
  return `<div class="tw"><table class="st"><thead><tr><th>Game</th>${cols.h.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows}<tr class="avg"><td>Avg</td>${cells(mean, true)}</tr></tbody></table></div>${GRADE_KEY}`;
}

const GROUPS = [['QB', 'Quarterbacks'], ['RB', 'Running backs'], ['WR', 'Wide receivers'], ['TE', 'Tight ends'], ['OL', 'Offensive line'],
  ['DL', 'Defensive line'], ['LB', 'Linebackers'], ['CB', 'Cornerbacks'], ['S', 'Safeties'],
  ['K', 'Kicker'], ['DST', 'Defense / special teams']];
function statsView(v) {
  let out = '', first = true;
  // the kicker goes with the team on offense, the D/ST with the team on defense
  const all = [...v.all, ...v.kicker, ...v.dst];
  const unitOf = (p) => (v.off.includes(p) || v.kicker.includes(p) ? 'off' : 'def');
  for (const [grp, label] of GROUPS) {
    const ps = all.filter((p) => p.grp === grp);
    if (!ps.length) continue;
    out += `<div class="sgroup">${label} · ${esc((unitOf(ps[0]) === 'off' ? v.offTeam : v.defTeam).nick)}</div>`;
    for (const p of ps) {
      out += `<details class="srow"${first ? ' open' : ''}><summary>${avatar(p, 41, unitOf(p))}<div class="who"><b>${esc(p.name)}</b><span>${esc(p.pos)}</span></div>${p.grp === 'K' || p.grp === 'DST' ? '' : pill(p.rating)}<span class="chev">${ICON.chev}</span></summary>${statsTable(p, 5)}</details>`;
      first = false;
    }
  }
  return `<p class="empty" style="padding-top:4px">Last five games for each starter, before this game. Swipe a table sideways for more columns.</p>${out}`;
}

/* ---- analysis ---- */
function pairText(kind, o, d, vd) {
  const T = {
    qb: { hard: `${d.name} is the most disruptive rusher on this front. Expect pressure and shorter drops for ${o.name}.`,
      mid: `${o.name} should get a workable pocket, with ${d.name} the main threat on passing downs.`,
      easy: `${o.name} grades well here. ${d.name} leads the rush, but the front is unlikely to take over.` },
    wr: { hard: `${d.name} is a tough cover for ${o.name}. Look for scheme help and targets going elsewhere.`,
      mid: `${o.name} and ${d.name} are evenly matched on outside routes.`,
      easy: `${o.name} grades above ${d.name} in this matchup, so expect targets to be steered this way.` },
    rb: { hard: `${d.name} fills gaps quickly. Yards for ${o.name} will be hard to come by between the tackles.`,
      mid: `${o.name} should find some room, with ${d.name} the key run defender.`,
      easy: `${o.name} has a favorable matchup against ${d.name}, which points to a heavier run share.` },
    te: { hard: `${d.name} makes ${o.name} a secondary option in the passing game.`,
      mid: `${o.name} and ${d.name} are close. Expect a few contested targets over the middle.`,
      easy: `${o.name} has the better of ${d.name}. A good target on third down.` },
    ol: { hard: 'The defensive front grades well against this line. Protection and run lanes will need help from the scheme.',
      mid: 'Line and front are close to even. Snap-by-snap execution decides this one.',
      easy: 'The line grades well against this front. Clean pockets and open run lanes are likely.' },
  };
  return T[kind][vd];
}
function analysisView(v) {
  const rated = (a) => a.filter((p) => p.rating !== null);
  const oAvg = avg(rated(v.off).map((p) => p.rating)), dAvg = avg(rated(v.defStart).map((p) => p.rating));
  const sorted = [...rated(v.off)].sort((a, b) => a.rating - b.rating);   // hardest (lowest) first
  const worst = sorted[0], best = sorted[sorted.length - 1];
  const meter = (r) => `var(--${rcls(r)})`;
  const oc = (title, val, txt) => `<div class="ocard"><h3>${title}</h3><div class="big">${f1(val)}</div><div class="meter"><i style="width:${val * 10}%;background:${meter(val)}"></i></div><p>${txt}</p></div>`;
  const get = (pos, i = 0) => pickBy(v.off, pos)[i];
  const ol = v.off.filter((p) => p.grp === 'OL'), dl = v.defStart.filter((p) => p.grp === 'DL');
  const mk = (kind, label, o) => (o ? { kind, label, o, d: v.byId[o.faces] } : null);
  const pairs = [mk('qb', 'Quarterback vs pass rush', get('QB')), mk('wr', 'Wide receiver 1 vs corner', get('WR', 0)), mk('wr', 'Wide receiver 2 vs corner', get('WR', 1)),
    mk('rb', 'Running back vs linebacker', get('RB')), mk('te', 'Tight end vs coverage', get('TE'))].filter((x) => x && x.d);
  if (ol.length && dl.length) pairs.push({ kind: 'ol', label: 'Offensive line vs defensive front',
    o: { name: 'Offensive line', pos: 'OL', rating: avg(rated(ol).map((p) => p.rating)), group: true },
    d: { name: dl.length === 3 ? 'Front three' : 'Front four', pos: 'DL', rating: avg(rated(dl).map((p) => p.rating)), group: true } });
  const sideEl = (p, unit) => {
    const ini = p.group ? p.pos : p.name.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase();
    return `<div class="pl ${unit}"><span class="av">${esc(ini)}${face(p)}</span><span class="nm">${esc(p.name)}</span><span class="ps">${esc(p.pos)}</span>${pill(p.rating)}</div>`;
  };
  const pr = pairs.map((x) => {
    const vd = rcls(x.o.rating);
    const tag = vd === 'hard' ? `Edge ${esc(v.defTeam.nick)}` : vd === 'easy' ? `Edge ${esc(v.offTeam.nick)}` : 'Even';
    return `<div class="pair"><div class="ph"><span class="kind">${x.label}</span><span class="vd ${vd}">${tag}</span></div>
      <div class="pp">${sideEl(x.o, 'off')}<span class="vs">VS</span>${sideEl(x.d, 'def')}</div><p>${esc(pairText(x.kind, x.o, x.d, vd))}</p></div>`;
  }).join('');
  const summary = worst ? `The ${esc(v.offTeam.nick)} offense averages ${f1(oAvg)} out of 10 against the ${esc(v.defTeam.nick)} defense. The hardest spot is ${esc(worst.name)} (${esc(worst.pos)}, ${f1(worst.rating)}). The best opportunity is ${esc(best.name)} (${esc(best.pos)}, ${f1(best.rating)}).` : 'Ratings are not available for this game yet.';
  return `<div class="outlook">
    ${oc(esc(v.offTeam.nick) + ' offense', oAvg || 0, rword(oAvg) + ' on average against ' + esc(v.defTeam.nick) + '.')}
    ${oc(esc(v.defTeam.nick) + ' defense', dAvg || 0, rword(dAvg) + ' on average against ' + esc(v.offTeam.nick) + '.')}
  </div>
  <div class="summary"><p>${summary}</p></div>
  <div class="day" style="margin-top:18px">Key matchups</div>${pr}
  <p class="empty">Ratings run from 0.0 to 10.0, where 10 is the easiest matchup. They blend how the opposing unit has performed this season with the specific players each one lines up against.</p>`;
}

/* ---- projections ---- */
const sgn = (n) => (n > 0 ? '+' : n < 0 ? '\u2212' : '') + Math.abs(n).toFixed(1);
const cap = (x) => String(x || '').replace(/^./, (c) => c.toUpperCase());
const posName = (g) => (g === 'DST' ? 'D/ST' : g);
function lineText(grp, l) {
  l = l || {};
  const n = (k) => Math.round((l[k] || 0) * 10) / 10;
  if (grp === 'K') return `${n('fg_pts')} pts from field goals, ${n('xp')} extra points`;
  if (grp === 'DST') return `${n('sacks')} sacks, ${n('takeaways')} takeaways, ${n('allowed')} pts allowed (expected)`;
  if (grp === 'QB') return `${R(l.pyd || 0)} pass yds, ${n('ptd')} TD, ${n('int')} INT \u00B7 ${R(l.ryd || 0)} rush yds`;
  if (grp === 'RB') return `${n('car')} car, ${R(l.ryd || 0)} yds, ${n('rtd')} TD \u00B7 ${n('rec')} rec, ${R(l.recyd || 0)} yds`;
  return `${n('tgt')} tgt, ${n('rec')} rec, ${R(l.recyd || 0)} yds, ${n('rectd')} TD`;
}
// Every bar in a list shares one scale, rounded up to a whole ten so the axis ends on a label.
const scaleMax = (players) => Math.ceil(Math.max(30, ...players.map((p) => p.ceil)) / 10) * 10;
function rangeBar(p, max) {
  const at = (x) => Math.max(0, Math.min(100, (x / max) * 100));
  // A label slides from left-aligned at 0 to right-aligned at the end, so it never leaves the bar.
  const mark = (x, text) => `<i style="left:${at(x)}%;transform:translateX(-${at(x)}%)">${text}</i>`;
  const axis = Array.from({ length: max / 10 + 1 }, (_, i) => `<u style="left:${at(i * 10)}%"></u>${mark(i * 10, i * 10)}`).join('');
  const has = p.actual !== null && p.actual !== undefined;
  return `<span class="rbar"><span class="rlim" aria-hidden="true">${mark(p.floor, f1(p.floor))}${mark(p.ceil, f1(p.ceil))}</span><span class="rng" role="img" aria-label="Range ${f1(p.floor)} to ${f1(p.ceil)}, projection ${f1(p.proj)}${has ? ', actual ' + f1(p.actual) : ''}"><i class="band" style="left:${at(p.floor)}%;width:${at(p.ceil) - at(p.floor)}%"></i><i class="tick" style="left:${at(p.proj)}%"></i>${has ? `<i class="act" style="left:${at(p.actual)}%"></i>` : ''}</span><span class="raxis" aria-hidden="true">${axis}</span></span>`;
}
function driverChips(p) {
  const d = p.drivers || {}, c = [];
  const chip = (cls, t) => c.push(`<span class="chip ${cls}">${t}</span>`);
  if (p.grp === 'K') chip('', `Team implied ${f1(d.implied)} pts`);
  if (p.grp === 'DST') chip('', `Opponent implied ${f1(d.opp_implied)} pts`);
  if (d.market_pct) chip(d.market_pct > 0 ? 'up' : 'dn', `Betting line ${sgn(d.market_pct)}%`);
  if (d.matchup_pct) chip(d.matchup_pct > 0 ? 'up' : 'dn', `Matchup ${sgn(d.matchup_pct)}%${d.rating !== null && d.rating !== undefined ? ' (' + f1(d.rating) + ')' : ''}`);
  if (p.grp !== 'QB' && d.tgt_share >= 0.05) chip('', `${R(d.tgt_share * 100)}% of targets`);
  if (p.grp !== 'WR' && p.grp !== 'TE' && d.car_share >= 0.05) chip('', `${R(d.car_share * 100)}% of carries`);
  if (p.availability) chip('dn', esc(cap(p.availability)));
  if (p.confidence === 'low') chip('', 'Small sample');
  return c.join('');
}
function marketCard(g) {
  const mk = g.market;
  if (!mk) return `<div class="mkcard"><p>No betting line is posted for this game yet. Projections use each team's recent trends until one appears.</p></div>`;
  const wx = [];
  if (mk.roof && mk.roof !== 'outdoors') wx.push(({ dome: 'Dome', closed: 'Roof closed', open: 'Roof open' })[mk.roof] || cap(mk.roof));
  if (mk.temp !== null && mk.temp !== undefined && (!mk.roof || mk.roof === 'outdoors' || mk.roof === 'open')) wx.push(`${mk.temp}\u00B0F`);
  if (mk.wind !== null && mk.wind !== undefined && (!mk.roof || mk.roof === 'outdoors' || mk.roof === 'open')) wx.push(`${mk.wind} mph wind`);
  return `<div class="mkcard"><div class="mkgrid">
    <div class="mk"><span>Line</span><b>${esc(mk.line)}</b></div>
    <div class="mk"><span>Total</span><b>${mk.total}</b></div>
    <div class="mk"><span>Implied points</span><b>${esc(g.away.abbr)} ${f1(mk.implied.away)} \u00B7 ${esc(g.home.abbr)} ${f1(mk.implied.home)}</b></div></div>
    ${wx.length ? `<div class="chips">${wx.map((x) => `<span class="chip">${esc(x)}</span>`).join('')}</div>` : ''}</div>`;
}
function projTeamBlock(team, list, max) {
  const kd = (p) => p.grp === 'K' || p.grp === 'DST';
  const shown = [...list.filter((p) => !kd(p)).slice(0, 10), ...list.filter((p) => p.grp === 'K'), ...list.filter((p) => p.grp === 'DST')];
  const rows = shown.map((p) => {
    const has = p.actual !== null && p.actual !== undefined;
    const right = has ? `<b class="${grade(p.grp, 'ppr', p.actual)}">${f1(p.actual)}</b><span>proj ${f1(p.proj)}</span>` : `<b>${f1(p.proj)}</b><span>${f1(p.floor)}\u2013${f1(p.ceil)}</span>`;
    const r = p.drivers && p.drivers.rating !== undefined ? p.drivers.rating : null;
    return `<details class="srow prj"><summary>${avatar({ name: p.name, injury: p.injury, photo: p.photo }, 41, 'off')}<div class="who"><b>${esc(p.name)}</b><span>${esc(posName(p.grp))}${p.availability ? ' \u00B7 ' + esc(cap(p.availability)) : ''}</span></div>${rating(r)}<div class="pj${has ? ' fin' : ''}">${right}</div><span class="chev">${ICON.chev}</span></summary>
      <div class="pbody">${rangeBar(p, max)}<p class="pline">${esc(lineText(p.grp, p.line))}</p><div class="chips">${driverChips(p)}</div></div></details>`;
  }).join('');
  return `<div class="sgroup">${esc(team.nick)}</div>${rows || '<div class="empty">No projections for this team.</div>'}`;
}
function projTab(m, v) {
  const g = v.g, P = m.projections || {};
  const lists = [P[g.away.abbr] || [], P[g.home.abbr] || []];
  if (!lists[0].length && !lists[1].length) return marketCard(g) + stateBox('No projections yet', 'Projections appear once a lineup is published.');
  const max = scaleMax(lists.flat());
  const final = g.status === 'final';
  return `${marketCard(g)}
    <p class="empty" style="padding:2px 4px 0">PPR points per player (standard scoring for K and D/ST). Tap a name to see what moved the number. The bar shows a likely range, with its low and high above it, on a points scale${final ? ', plus the actual result (dot)' : ''}.</p>
    ${projTeamBlock(g.away, lists[0], max)}${projTeamBlock(g.home, lists[1], max)}
    <p class="empty">Projections combine recent usage, player efficiency, the betting line, the 0 to 10 matchup rating, recent boom/bust history and RB/WR usage trends. Injury report status is applied as of the last data sync.</p>`;
}

/* ---- live fantasy stats ---- */
const LIVE_POS = ['ALL', 'QB', 'RB', 'WR', 'TE'];
// While a game is on, running totals only turn green once they get there; rates, picks and fumbles show right away.
const LIVE_NOW = ['cmp_pct', 'ypc', 'int'];
function liveLine(s, grp, final) {
  if (!s) return '';
  const o = [];
  const n = (key, v, text = R(v)) => {
    const c = grade(grp, key, v);
    return tint(final || LIVE_NOW.includes(key) || c === 'g-good' ? c : '', text);
  };
  const P = s.pass, U = s.rush, C = s.rec;
  if (P && P.att) o.push(`${n('cmp_pct', (100 * P.cmp) / P.att, `${R(P.cmp)}/${R(P.att)}`)}, ${n('pyd', P.yds)} yds, ${n('ptd', P.td)} TD${P.int ? `, ${n('int', P.int)} INT` : ''}`);
  if (U && U.car) o.push(`${n('car', U.car)} car, ${n('ryd', U.yds)} yds, ${n('ypc', U.yds / U.car, f1(U.yds / U.car))} avg${U.td ? `, ${n('rtd', U.td)} TD` : ''}`);
  if (C && (C.tgt || C.rec)) o.push(`${n('rec', C.rec)}/${n('tgt', C.tgt)} rec, ${n('recyd', C.yds)} yds${C.td ? `, ${n('rectd', C.td)} TD` : ''}`);
  return o.join(' \u00B7 ');
}
function liveView(v) {
  const L = state.live && state.live.gid === state.gid ? state.live : null;
  if (!L || (L.loading && !L.data)) return loadingBox('Loading live stats\u2026');
  if (!L.data) return stateBox('Live stats are unavailable', L.error || 'Try again in a moment.', 'live');
  const d = L.data, gm = d.game, g = v.g, pre = gm.state === 'pre', inPlay = gm.state === 'in';
  const sc = gm.score || {};
  const status = pre ? `Kickoff ${dfmt(g.kickoff, { weekday: 'short' })} ${tfmt(g.kickoff)}` : gm.state === 'post' ? 'Final' : (gm.detail || 'In progress');
  const ch = L.changes, bumping = ch && Date.now() < L.bumpUntil;
  const bump = (on) => (on && bumping ? ' class="bump"' : '');
  const head = `<div class="lvhead"><div class="lvteams"><span class="away">${esc(g.away.abbr)} <b${bump(ch && ch.away)}>${sc.away ?? '\u2013'}</b></span><span class="home">${esc(g.home.abbr)} <b${bump(ch && ch.home)}>${sc.home ?? '\u2013'}</b></span></div>
    <div class="lvst${inPlay ? ' on' : ''}">${inPlay ? '<i class="dot"></i>' : ''}${esc(status)}</div></div>`;
  const chips = `<div class="chips pos">${LIVE_POS.map((x) => `<button data-lpos="${x}" aria-pressed="${state.livePos === x}">${x === 'ALL' ? 'All' : x}</button>`).join('')}</div>`;
  let list = d.players.filter((p) => state.livePos === 'ALL' || p.grp === state.livePos);
  list = pre ? list.filter((p) => p.proj).sort((a, b) => b.proj.ppr - a.proj.ppr) : list.filter((p) => p.live || (p.proj && p.proj.ppr >= 5));
  const rows = list.slice(0, 40).map((p) => {
    const pj = p.proj ? p.proj.ppr : null;
    const big = pre ? (pj !== null ? f1(pj) : '\u2013') : f1(p.ppr);
    const sub = pre ? (p.proj ? `Range ${f1(p.proj.floor)}\u2013${f1(p.proj.ceil)}` : '')
      : pj === null ? '' : inPlay && p.pace !== null ? `Proj ${f1(pj)} \u00B7 On pace for ${f1(p.pace)}` : `Proj ${f1(pj)}`;
    const bar = !pre && pj ? `<span class="pace"><i class="${p.ppr >= pj ? 'over' : ''}" style="width:${Math.min(100, (p.ppr / pj) * 100)}%"></i></span>` : '';
    const pc = pre ? '' : grade(p.grp, 'ppr', p.ppr);
    const moved = !pre && ch ? ch.players.get(liveKey(p)) : undefined;
    const bcls = [!inPlay || pc === 'g-good' ? pc : '', moved && bumping ? 'bump' : ''].filter(Boolean).join(' ');
    const delta = moved ? `<span class="delta ${moved > 0 ? 'up' : 'dn'}">${signed(moved)}</span>` : '';
    return `<div class="lrow"><div class="lw"><b>${esc(p.name)}</b><span>${esc(p.team || '')}${p.grp ? ' \u00B7 ' + esc(p.grp) : ''}</span><em>${liveLine(p.live, p.grp, !inPlay) || (pre ? '' : 'No stats yet')}</em></div>
      <div class="lp"><b class="${bcls}">${big}</b>${delta}<span>${pre ? 'PROJ' : 'PPR'}</span></div>${bar}${sub ? `<div class="lsub">${sub}</div>` : ''}</div>`;
  }).join('');
  const note = L.error ? `Refresh failed (${esc(L.error)}). Showing the last update.` : '';
  return `${head}${chips}${pre ? '' : GRADE_KEY}${note ? `<p class="warn">${note}</p>` : ''}${rows || '<div class="empty">No fantasy players to show yet.</div>'}
    <div class="foot">${L.at ? 'Updated ' + tfmt(L.at) + ' \u00B7 ' : ''}${d.source === 'nflverse' ? 'Final stats from nflverse' : inPlay ? 'Refreshes every 15 seconds' : 'Live feed: ESPN'} \u00B7 <button class="link" data-retry="live">Refresh</button></div>
    <p class="empty">PPR: 1 point per catch, 0.1 per rush or receiving yard, 0.04 per passing yard, 6 per rushing or receiving touchdown, 4 per passing touchdown, \u22122 per interception or lost fumble. Live numbers leave out two-point conversions. On pace = points so far plus the pre-game projection for the share of the game left.</p>`;
}

/* ---- player page ---- */
// [heading, stat key or function, how the season column is combined]
const n0 = (k) => (s) => s[k] ?? 0;
const PCOLS = {
  QB: [['CMP', 'cmp'], ['ATT', 'att'], ['PASS YD', 'pyd'], ['PASS TD', 'ptd'], ['INT', 'int'], ['SCK', 'sk'], ['CAR', 'car'], ['RUSH YD', 'ryd'], ['RUSH TD', 'rtd'], ['FUM', 'fl'], ['SNAP%', 'snap_pct', 'avg']],
  RB: [['CAR', 'car'], ['RUSH YD', 'ryd'], ['AVG', 'ypc', 'rate'], ['RUSH TD', 'rtd'], ['TGT', 'tgt'], ['REC', 'rec'], ['REC YD', 'recyd'], ['REC TD', 'rectd'], ['FUM', 'fl'], ['SNAP%', 'snap_pct', 'avg']],
  WR: [['TGT', 'tgt'], ['REC', 'rec'], ['REC YD', 'recyd'], ['REC TD', 'rectd'], ['AIR YD', 'ay'], ['TGT%', 'tgt_pct', 'avg'], ['CAR', 'car'], ['RUSH YD', 'ryd'], ['RUSH TD', 'rtd'], ['FUM', 'fl'], ['SNAP%', 'snap_pct', 'avg']],
  K: [['FGM', 'fgm'], ['FGA', 'fga'], ['LONG', 'long', 'max'], ['XPM', 'xpm'], ['XPA', 'xpa']],
  DST: [['SACKS', 'sck'], ['TAKEAWAYS', 'to'], ['PTS ALLOWED', 'pa']],
};
PCOLS.TE = PCOLS.WR;
function playerView() {
  const back = '<a class="pback" href="#proj">' + ICON.back + 'Players</a>';
  if (state.error) return back + stateBox('Could not load this player', state.error, true);
  const d = state.player;
  if (!d) return back + listSkeleton('Loading player');
  const p = d.player, cols = PCOLS[p.grp] || [];
  const games = d.games;
  // older rows (synced before this page existed) may not carry every stat: show a dash instead of a false zero
  const show = (v) => (v === undefined || v === null ? '\u2013' : String(Math.round(v * 10) / 10));
  const combine = (key, how) => {
    if (how === 'rate') { const [a, b] = RATES[key]; return statVal({ [a]: combine(a), [b]: combine(b) }, key); }
    const v = games.map((g) => g.s[key]).filter((x) => x !== undefined && x !== null);
    if (!v.length) return null;
    return how === 'avg' ? avg(v) : how === 'max' ? Math.max(...v) : v.reduce((a, b) => a + b, 0);
  };
  const pts = games.map((g) => g.s.ppr).filter((x) => x !== undefined);
  const total = pts.reduce((a, b) => a + b, 0);
  const tile = (label, value) => `<div class="mk"><span>${label}</span><b>${value}</b></div>`;

  const n = d.next;
  let week = `<div class="mkcard"><p>No game in Week ${d.week}.</p></div>`;
  if (n) {
    const j = n.projection;
    const when = `Week ${n.week} ${n.away ? '@' : 'vs'} ${esc(n.opp)} \u00B7 ${dfmt(n.kickoff, { weekday: 'short' })} ${tfmt(n.kickoff)}`;
    const why = d.injury && d.injury.status === 'Out'
      ? (d.injury.week === n.week ? 'Ruled out for this game.' : `Ruled out in Week ${d.injury.week}; no new designation yet.`)
      : 'No projection for this game.';
    week = `<div class="mkcard"><p>${when}</p>${j ? `<div class="pbig"><b>${f1(j.proj)}</b><span>projected points</span></div>${rangeBar(j, scaleMax([j]))}<p>${lineText(j.grp, j.line)}</p><div class="chips">${driverChips(j)}</div>` : `<p><b>${why}</b></p>`}<a class="pgame" href="#game/${encodeURIComponent(n.game)}/proj">See the full matchup</a></div>`;
  }

  const AS_RATE = { cmp: 'cmp_pct', fgm: 'fg_pct', xpm: 'xp_pct' }; // made/completed columns are graded on their percentage
  const gkey = (k) => AS_RATE[k] || k;
  const td = (cls, text) => `<td class="${cls}">${text}</td>`;
  const rows = games.map((g) => `<tr><td>W${g.week} ${g.away ? '@' : 'vs'} ${esc(g.opp || '')}</td>${td(grade(p.grp, 'ppr', g.s.ppr), `<b>${show(g.s.ppr)}</b>`)}<td>${g.proj === null ? '\u2013' : f1(g.proj)}</td>${cols.map(([, k]) => td(grade(p.grp, gkey(k), statVal(g.s, gkey(k))), show(statVal(g.s, k)))).join('')}</tr>`).join('');
  // season totals are not graded (the cutoffs are per game), but rates and the longest kick still are
  const sum = `<tr class="avg"><td>Season</td><td>${show(total)}</td><td></td>${cols.map(([, k, how]) => {
    const key = gkey(k), graded = RATES[key] || how === 'avg' || how === 'max';
    return td(graded ? grade(p.grp, key, RATES[key] ? combine(key, 'rate') : combine(k, how)) : '', show(combine(k, how)));
  }).join('')}</tr>`;
  const ppg = pts.length ? total / pts.length : null;
  const per = `<tr class="avg"><td>Per game</td>${td(grade(p.grp, 'ppr', ppg), ppg === null ? '\u2013' : f1(ppg))}<td></td>${cols.map(([, k, how]) => {
    const v = combine(k, how), key = gkey(k), shown = v === null || how ? v : v / games.length;
    return td(grade(p.grp, key, RATES[key] ? combine(key, 'rate') : shown), shown === null ? '\u2013' : how ? show(shown) : f1(shown));
  }).join('')}</tr>`;
  const log = games.length
    ? `<div class="tw"><table class="st log"><thead><tr><th>Game</th><th>PTS</th><th>PROJ</th>${cols.map(([h]) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows}${sum}${per}</tbody></table></div>${GRADE_KEY}`
    : '<div class="empty">No games played this season.</div>';

  return `${back}
    <header class="phead">${p.photo ? avatar(p, 77, 'off') : ''}${p.team ? logo(p.team) : ''}<div><h1>${esc(p.name)}</h1><p>${esc(posName(p.grp))}${p.number !== null && p.number !== undefined ? ' \u00B7 #' + p.number : ''}${p.team ? ' \u00B7 ' + esc(p.team.name) : ''}</p>
      ${d.injury && d.injury.week >= d.week - 1 ? `<span class="chip dn">${esc(d.injury.status)} \u00B7 Week ${d.injury.week}${d.injury.detail ? ' \u00B7 ' + esc(d.injury.detail) : ''}</span>` : ''}</div></header>
    ${week}
    <div class="sgroup">${d.season} season</div>
    <div class="mkcard"><div class="mkgrid">${tile('Games', games.length)}${tile(p.grp === 'K' || p.grp === 'DST' ? 'Points' : 'PPR points', f1(total))}${tile('Per game', pts.length ? tint(grade(p.grp, 'ppr', total / pts.length), f1(total / pts.length)) : '\u2013')}${tile('Best', pts.length ? tint(grade(p.grp, 'ppr', Math.max(...pts)), f1(Math.max(...pts))) : '\u2013')}</div></div>
    <div class="sgroup">Game log</div>${log}`;
}

/* ---- projections hub ---- */
const PROJ_POS = ['ALL', 'QB', 'RB', 'WR', 'TE', 'K', 'DST'];
const PROJ_TOP = 80;
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/-/g, ' ').replace(/[^a-z0-9 ]/g, '');
// Shows the rows that match the position and the search box without redrawing, so the box keeps focus.
function filterProj() {
  const P = state.proj, words = plain(P.q).split(' ').filter(Boolean);
  let n = 0;
  for (const row of $screen.querySelectorAll('.prj-row')) {
    let ok = (P.pos === 'ALL' || row.dataset.pos === P.pos) && words.every((w) => ` ${row.dataset.q}`.includes(` ${w}`));
    if (ok) { n += 1; row.querySelector('.rk').textContent = row.dataset.rank && !words.length && P.pos === 'ALL' ? row.dataset.rank : n; }
    if (ok && !words.length && n > PROJ_TOP) ok = false;
    row.hidden = !ok;
  }
  const none = document.getElementById('pnone');
  if (none) none.hidden = n > 0 || P.loading;
}
function projView() {
  const P = state.proj, d = P.data;
  if (P.error && !d) return stateBox('Could not load projections', P.error, 'proj');
  if (!d) return listSkeleton('Loading projections');
  const cur = d.weeks.find((w) => w.week === d.week);
  const opts = d.weeks.map((w) => `<option value="${w.week}"${w.week === d.week ? ' selected' : ''}>${esc(weekLabel(w))}${w.week === d.currentWeek ? ' \u00B7 This week' : ''}</option>`).join('');
  const search = `<input id="psearch" class="search" type="search" placeholder="Search player or team" aria-label="Search player or team" autocomplete="off" value="${esc(P.q)}">`;
  const chips = `${search}<div class="chips pos">${PROJ_POS.map((x) => `<button data-ppos="${x}" aria-pressed="${P.pos === x}">${x === 'ALL' ? 'All' : posName(x)}</button>`).join('')}</div>`;
  const max = scaleMax(d.players);
  const rows = d.players.map((p, i) => {
    const has = p.actual !== null && p.actual !== undefined;
    return `<a class="prj-row" data-pos="${esc(p.grp)}" data-q="${esc(plain(`${p.name} ${p.team}`))}" data-rank="${i + 1}" href="#player/${encodeURIComponent(p.id)}/${d.week}"><span class="rk">${i + 1}</span>
      <div class="who"><b>${esc(p.name)}</b><span>${esc(p.team)} \u00B7 ${esc(posName(p.grp))} \u00B7 ${p.away ? '@' : 'vs'} ${esc(p.opp)}${p.availability ? ' \u00B7 ' + esc(cap(p.availability)) : ''}</span>${rangeBar({ floor: p.floor, ceil: p.ceil, proj: p.proj, actual: p.actual }, max)}</div>
      ${rating(p.rating)}<div class="pj${has ? ' fin' : ''}">${has ? `<b class="${grade(p.grp, 'ppr', p.actual)}">${f1(p.actual)}</b><span>proj ${f1(p.proj)}</span>` : `<b>${f1(p.proj)}</b><span>${dfmt(p.kickoff, { weekday: 'short' })} ${tfmt(p.kickoff)}</span>`}</div></a>`;
  }).join('');
  return `<div class="hhead"><div><h1>Players</h1><p>${cur ? esc(weekLabel(cur)) : ''} \u00B7 Full PPR</p></div>
    <label class="weeksel"><select id="pweek" aria-label="Select week">${opts}</select>${ICON.down}</label></div>${chips}
    ${staleNote()}${P.error ? `<p class="warn">${esc(P.error)}</p>` : ''}
    ${P.loading && d.week !== P.week ? rowsSkeleton('Loading projections') : rows}<div class="empty" id="pnone" hidden>${d.players.length ? 'No player or team matches.' : 'No projections for this week yet.'}</div>
    <p class="empty">Top 80 by projected points; search to find anyone else. The colored badge is the 0 to 10 matchup rating (10 is the easiest matchup). Each projection combines recent usage, player efficiency, the betting line, that rating, recent boom/bust history and (RB, WR) usage trends. Kickers and D/ST use the betting line and recent team form.</p>`;
}

const nameSize = (s) => (s.length >= 10 ? 'xxxl' : s.length >= 9 ? 'xxl' : s.length >= 7 ? 'xl' : '');

function gameView() {
  if (state.error) return `<div class="ghead"><div class="gtop"><a class="back" href="#home" aria-label="Back to games">${ICON.back}</a></div></div>` + stateBox('Could not load this game', state.error, true);
  const m = state.match;
  if (!m) return `<div class="ghead"><div class="gtop"><a class="back" href="#home" aria-label="Back to games">${ICON.back}</a></div></div>` + skeleton('Loading matchup', `<div class="skel-h"></div><div class="skel-tabs"></div>${bars(8, 'skel-row')}`);
  const v = view(m), g = v.g;
  const when = g.status === 'final' && g.away.score !== null ? `Final · ${esc(g.away.abbr)} ${g.away.score}, ${esc(g.home.abbr)} ${g.home.score}`
    : dfmt(g.kickoff, { weekday: 'short', month: 'short', day: 'numeric' }) + ' · ' + tfmt(g.kickoff);
  const tabs = [['matchup', 'Matchup'], ['proj', 'Projections'], ['live', 'Live'], ['stats', 'Stats'], ['analysis', 'Analysis']];
  const body = state.tab === 'proj' ? projTab(m, v) : state.tab === 'live' ? liveView(v)
    : !v.off.length ? stateBox('No lineup yet', 'Depth charts for this game have not been published.')
    : state.tab === 'stats' ? statsView(v) : state.tab === 'analysis' ? analysisView(v) : fieldView(v);
  return `<div class="ghead">
    <div class="gtop"><a class="back" href="#home" aria-label="Back to games">${ICON.back}</a><span class="kick">Week ${g.week} · ${when}</span></div>
    <div class="lock">
      <div class="side">${logo(v.offTeam)}<div><div class="tn ${nameSize(v.offTeam.nick)}">${esc(v.offTeam.nick)}</div><div class="un o">Offense</div></div></div>
      <button class="swap" id="swap" aria-label="Switch sides: show ${esc(v.defTeam.nick)} offense against ${esc(v.offTeam.nick)} defense">${ICON.swap}<span>Switch</span></button>
      <div class="side r"><div><div class="tn ${nameSize(v.defTeam.nick)}">${esc(v.defTeam.nick)}</div><div class="un d">Defense</div></div>${logo(v.defTeam)}</div>
    </div>
    <div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-tab="${k}" aria-selected="${state.tab === k}" tabindex="${state.tab === k ? 0 : -1}">${l}${k === 'live' && g.status === 'live' ? '<i class="dot" title="Game in progress"></i>' : ''}</button>`).join('')}</div>
  </div><div class="gbody">${staleNote()}${body}</div>`;
}

function prefsView() {
  const s = state.status;
  const sync = !s ? 'Checking…' : s.error ? 'Unavailable' : s.lastSync ? `${ago(s.lastSync)} (${dfmt(s.lastSync, { month: 'short', day: 'numeric' })} ${tfmt(s.lastSync)})` : 'Never';
  const sum = s && s.summary ? s.summary : null;
  const c = LU.conn;
  const league = c ? `<div class="row"><span>League</span><span>${esc(c.league.name)}</span></div>
      <div class="row"><span>Team</span><span>${esc(c.teamName || (LU.data && LU.data.team && LU.data.team.name) || `Team ${c.rosterId}`)}</span></div>
      <div class="row"><span>Sleeper user</span><span>${esc(c.username || '')}</span></div>
      <div class="row"><span></span><button class="link" data-lu-disconnect>Disconnect league</button></div>`
    : '<p>Not connected. <a href="#lineup">Connect on the Lineup tab</a></p>';
  return `<div class="prefs"><h1>Settings</h1>
    <div class="card"><h2>Fantasy league</h2>${league}</div>
    <div class="card"><h2>Coming soon</h2><p>Notifications, favorite teams and display options will live here. Nothing to configure yet.</p></div>
    <div class="card"><h2>Data</h2>
      <div class="row"><span>Last sync</span><span>${esc(sync)}</span></div>
      ${sum ? `<div class="row"><span>Season</span><span>${esc(sum.season)}</span></div><div class="row"><span>Games</span><span>${esc(sum.games)}</span></div><div class="row"><span>Players</span><span>${esc(sum.players)}</span></div>` : ''}
      <div class="row"><span>Rating scale</span><span>0.0 to 10.0, 10 is the easiest matchup</span></div>
      <div class="row"><span>Fantasy scoring</span><span>Full PPR</span></div>
      <div class="row"><span>Stats, lines, injuries</span><span>nflverse (CC-BY 4.0)</span></div>
      <div class="row"><span>Live game stats</span><span>ESPN (unofficial feed)</span></div></div></div>`;
}

/* ---------- lineup (Sleeper) ---------- */
// Connect once (username -> league -> team); the choice is kept on this device. The lineup then refreshes every minute
// while any of the players involved is in a game.
const LU = { conn: pref('sleeper'), username: (pref('sleeper') || {}).username || '', leagues: null, user: null, teams: null,
  league: null, busy: false, formError: null, data: null };
let lineupTimer = null;
const LINEUP_REFRESH_MS = 60000;
const luPath = (c) => `/api/lineup?league=${encodeURIComponent(c.league.id)}&roster=${encodeURIComponent(c.rosterId)}`;

async function loadLineup() {
  clearTimeout(lineupTimer);
  if (!LU.conn) { token++; state.loading = false; state.error = null; render(true); return; }
  const ok = await fetchInto(luPath(LU.conn), (d) => { LU.data = d; }, () => { LU.data = null; });
  if (ok) scheduleLineup();
}
function lineupLive(d) {
  return !!d && [...(d.team ? d.team.starters : []), ...(d.opponent ? d.opponent.starters : [])].some((p) => p.game && p.game.status === 'live');
}
function scheduleLineup() {
  clearTimeout(lineupTimer);
  if (state.view !== 'lineup' || !LU.conn || !lineupLive(LU.data)) return;
  lineupTimer = setTimeout(async () => {
    if (document.hidden) return scheduleLineup();
    const conn = LU.conn;
    try {
      const d = await api(luPath(conn));
      if (LU.conn !== conn) return;
      save(luPath(conn), d); LU.data = d; state.staleNote = null;
    } catch (e) { state.staleNote = staleText(e); }
    if (state.view === 'lineup') render(false);
    scheduleLineup();
  }, LINEUP_REFRESH_MS);
}

// Forget the connected league on this device (the username stays filled in for reconnecting).
function disconnectLeague() {
  LU.conn = null; LU.data = null; LU.leagues = null; LU.teams = null; LU.formError = null; state.error = null;
  setPref('sleeper', null); forgetSaved('/api/lineup'); clearTimeout(lineupTimer);
}

async function findLeagues(name) {
  LU.username = name; LU.formError = null; LU.leagues = null; LU.teams = null;
  if (!name) { LU.formError = 'Enter your Sleeper username.'; return render(false); }
  LU.busy = true; render(false);
  try {
    const d = await api('/api/lineup?user=' + encodeURIComponent(name));
    LU.user = d.user; LU.leagues = d.leagues;
    if (!d.leagues.length) LU.formError = `${d.user.name} has no Sleeper leagues for ${d.season}.`;
  } catch (e) { LU.formError = e.message; }
  LU.busy = false; render(false);
}
async function lineupClick(el) {
  if (el.hasAttribute('data-lu-change') || el.hasAttribute('data-lu-disconnect')) {
    disconnectLeague();
    render(el.hasAttribute('data-lu-change'));
    const box = el.hasAttribute('data-lu-change') && document.getElementById('sleeper-user'); if (box) box.focus();
    return;
  }
  if (el.dataset.luLeague) {
    LU.league = LU.leagues.find((l) => l.id === el.dataset.luLeague); LU.busy = true; LU.formError = null; render(false);
    try { LU.teams = (await api('/api/lineup?league=' + encodeURIComponent(LU.league.id))).teams; } catch (e) { LU.formError = e.message; }
    LU.busy = false; render(false);
    return;
  }
  if (el.dataset.luRoster) {
    const team = (LU.teams || []).find((t) => String(t.rosterId) === el.dataset.luRoster);
    LU.conn = { username: LU.username, userId: LU.user && LU.user.id, league: { id: LU.league.id, name: LU.league.name },
      rosterId: Number(el.dataset.luRoster), teamName: team ? team.name : null };
    setPref('sleeper', LU.conn);
    LU.leagues = null; LU.teams = null;
    loadLineup();
  }
}

function connectView() {
  const err = LU.formError ? `<p class="warn" role="alert">${esc(LU.formError)}</p>` : '';
  const form = `<form id="lu-user-form" class="lu-form" autocomplete="off">
      <label for="sleeper-user">Sleeper username</label>
      <div class="lu-in"><input id="sleeper-user" name="username" type="text" autocapitalize="none" spellcheck="false" value="${esc(LU.username)}">
      <button type="submit"${LU.busy ? ' disabled' : ''}>${LU.busy && !LU.leagues ? 'Finding\u2026' : 'Find leagues'}</button></div></form>`;
  let pick = '';
  if (LU.teams) {
    const me = LU.user && LU.user.id;
    const teams = [...LU.teams].sort((a, b) => (b.ownerId === me) - (a.ownerId === me));
    pick = `<div class="sgroup">Pick your team in ${esc(LU.league.name)}</div><div class="lu-pick">${teams.map((t) => `<button data-lu-roster="${t.rosterId}">
      <b>${esc(t.name)}</b><span>${esc(t.owner || '')} \u00B7 ${esc(t.record)}</span>${t.ownerId === me ? '<span class="chip">You</span>' : ''}</button>`).join('')}</div>`;
  } else if (LU.leagues && LU.leagues.length) {
    pick = `<div class="sgroup">Pick a league</div><div class="lu-pick">${LU.leagues.map((l) => `<button data-lu-league="${esc(l.id)}">
      <b>${esc(l.name)}</b><span>${esc(l.scoring)} \u00B7 ${esc(l.teams)} teams</span></button>`).join('')}</div>`;
  }
  return `<div class="hhead"><div><h1>Lineup</h1><p>Connect your Sleeper league</p></div></div>
    <div class="card lu-intro"><p>See your starters and bench with this app's projections and matchup ratings, live points during games, and what to change before kickoff. Read only: nothing is changed in Sleeper.</p></div>
    ${form}${err}${pick}`;
}

function luRow(p, week) {
  if (p.empty) return `<div class="lu-row empty"><span class="lu-slot">${esc(p.slot)}</span><div class="who"><b>Empty</b><span>No player in this slot</span></div><div class="lu-pts"><b>\u2013</b></div></div>`;
  const g = p.game, st = g ? g.status : null;
  const when = p.bye ? 'Bye' : !g ? '' : st === 'live' ? 'Live' : st === 'final' ? 'Final' : `${dfmt(g.kickoff, { weekday: 'short' })} ${tfmt(g.kickoff)}`;
  const where = p.opp ? `${p.away ? '@' : 'vs'} ${esc(p.opp)}` : '';
  const played = (st === 'live' || st === 'final') && p.live !== null;
  const main = played ? f1(p.live) : p.proj !== null ? f1(p.proj) : '\u2013';
  const sub = played ? (p.proj !== null ? `proj ${f1(p.proj)}` : 'pts') : p.proj !== null ? `${f1(p.floor)}\u2013${f1(p.ceil)}` : '';
  const inj = p.injury ? `<span class="chip${p.out ? ' dn' : ''}">${esc(p.injury)}</span>` : '';
  const body = `<span class="lu-slot">${esc(p.slot)}</span>
    <div class="who"><b>${esc(p.name)}</b><span>${[esc(p.team || ''), where].filter(Boolean).join(' \u00B7 ')}${when ? ` \u00B7 <span class="lu-st${st === 'live' ? ' on' : ''}">${esc(when)}</span>` : ''}</span>${inj}</div>
    ${pill(p.rating)}<div class="lu-pts${played ? ' played' : ''}"><b>${main}</b><span>${sub}</span></div>`;
  return p.id ? `<a class="lu-row${p.out || p.bye ? ' warnrow' : ''}" href="#player/${encodeURIComponent(p.id)}/${week}">${body}</a>`
    : `<div class="lu-row${p.out || p.bye ? ' warnrow' : ''}">${body}</div>`;
}

function lineupView() {
  if (!LU.conn) return connectView();
  if (state.error && !LU.data) return `<div class="hhead"><div><h1>Lineup</h1><p>${esc(LU.conn.league.name)}</p></div></div>` + stateBox('Could not load your lineup', state.error, 'lineup')
    + '<div class="lu-err-actions"><button class="link" data-lu-change>Change league</button></div>';
  const d = LU.data;
  if (!d) return listSkeleton('Loading your lineup');
  const t = d.team, o = d.opponent, tot = d.totals;
  const side = (x, live, fin, r) => `<div class="lu-side${r ? ' r' : ''}"><b class="lu-name">${esc(x.name)}</b><span>${esc(x.record)}</span>
    <b class="lu-live">${f1(live || 0)}</b><span class="lu-fin">Projected final ${f1(fin)}</span></div>`;
  const match = o ? `<div class="lu-match">${side(t, tot.live, tot.projectedFinal)}<span class="vs">VS</span>${side(o, tot.oppLive, tot.oppProjectedFinal, true)}
      <div class="lu-win" aria-hidden="true"><i style="width:${tot.winChance}%"></i></div><p class="lu-chance">${tot.winChance}% to win</p></div>`
    : `<div class="lu-match solo">${side(t, tot.live, tot.projectedFinal)}<p class="lu-chance">No matchup this week.</p></div>`;
  const alerts = d.alerts.length ? `<ul class="lu-alerts" aria-label="Lineup alerts">${d.alerts.map((a) => `<li class="${esc(a.tone)}">${esc(a.text)}</li>`).join('')}</ul>` : '';
  const group = (name, label, ps) => `<div class="sgroup">${label}</div><div data-group="${name}">${ps.map((p) => luRow(p, d.week)).join('') || '<div class="empty">Nobody here.</div>'}</div>`;
  const opp = o ? `<details class="lu-opp"><summary>${esc(o.name)}'s lineup \u00B7 proj ${f1(tot.oppProj)}<span class="chev">${ICON.chev}</span></summary>${o.starters.map((p) => luRow(p, d.week)).join('')}</details>` : '';
  return `<div class="hhead"><div><h1>Lineup</h1><p>${esc(d.league.name)} \u00B7 Week ${d.week} \u00B7 ${esc(d.league.scoring.label)}</p></div></div>
    ${staleNote()}${match}${alerts}
    ${group('starters', `Starters \u00B7 proj ${f1(tot.proj)}`, t.starters)}${group('bench', 'Bench', t.bench)}${opp}
    <div class="foot">Synced from Sleeper \u00B7 <button class="link" data-lu-change>Change league</button></div>
    <p class="empty">Projections are this app's, converted to your league's points per catch and per passing touchdown; other custom scoring rules are not included. Live points come from Sleeper and use your league's exact scoring. The colored badge is the 0 to 10 matchup rating (10 is the easiest matchup).</p>`;
}

/* ---------- sheet ---------- */
function sheetView() {
  if (!state.sheet || !state.match) { $sheet.hidden = true; $sheet.innerHTML = ''; return; }
  const v = view(state.match);
  const p = v.all.find((x) => x.id === state.sheet);
  if (!p) { $sheet.hidden = true; return; }
  const unit = v.off.includes(p) ? 'off' : 'def';
  const f = v.byId[p.faces];
  $sheet.hidden = false;
  $sheet.innerHTML = `<div class="panel" role="dialog" aria-modal="true" aria-label="${esc(p.full)} details"><div class="grab"></div>
    <div class="ptop">${avatar(p, 62, unit)}<div><h2>${esc(p.full)}</h2><span>${esc(p.pos)} · ${esc((unit === 'off' ? v.offTeam : v.defTeam).name)}</span></div>
      <button class="close" data-close aria-label="Close">${ICON.x}</button></div>
    ${p.rating === null ? '<p class="facing">No rating available for this player.</p>' : `<div class="rate"><b>${f1(p.rating)}</b><span>of 10 · ${rword(p.rating)}</span></div>
    <div class="meter"><i style="width:${p.rating * 10}%;background:var(--${rcls(p.rating)})"></i></div>`}
    ${f ? `<p class="facing">${p.pos === 'QB' && unit === 'off' ? 'Pass rush led by' : 'Lines up against'} <b>${esc(f.full)}</b> (${esc(f.pos)}${f.rating === null ? '' : ', ' + f1(f.rating)})</p>` : ''}
    ${p.injury ? `<p class="injline">Injury report: <b class="${esc(p.injury.status.toLowerCase())}">${esc(p.injury.status)}</b>${p.injury.detail ? ' (' + esc(p.injury.detail) + ')' : ''}</p>` : ''}
    <div class="sub">Last 3 games</div>${statsTable(p, 3)}</div>`;
}

/* ---------- render ---------- */
function render(reset) {
  $screen.innerHTML = (state.refreshing ? '<div class="refreshing" role="status" aria-label="Updating"></div>' : '') + (state.view === 'game' ? gameView() : state.view === 'prefs' ? prefsView() : state.view === 'proj' ? projView() : state.view === 'player' ? playerView() : state.view === 'lineup' ? lineupView() : homeView());
  const here = state.view === 'prefs' ? 'prefs' : state.view === 'lineup' ? 'lineup' : state.view === 'proj' || state.view === 'player' ? 'proj' : 'home';
  for (const k of ['home', 'proj', 'lineup', 'prefs']) {
    const a = document.getElementById('nav-' + k);
    if (k === here) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  if (reset) $screen.scrollTop = 0;
  if (state.view === 'proj') filterProj();
  sheetView();
}

// image load and error events do not bubble, so listen in the capture phase
document.addEventListener('load', (e) => { if (e.target.matches && e.target.matches('.av img')) e.target.parentNode.classList.add('has-photo'); }, true);
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!img.matches || !img.matches('.av img')) return;
  if (img.dataset.full) { img.src = img.dataset.full; delete img.dataset.full; } // no small copy: use the original
  else img.remove();
}, true);
document.addEventListener('click', (e) => {
  if (e.target === $sheet) { state.sheet = null; sheetView(); return; }
  const lu = e.target.closest('[data-lu-league],[data-lu-roster],[data-lu-change],[data-lu-disconnect]');
  if (lu) return lineupClick(lu);
  const t = e.target.closest('[data-tab],#swap,[data-pid],[data-close],[data-retry],[data-lpos],[data-ppos]');
  if (!t) return;
  if (t.dataset.tab) setTab(t.dataset.tab);
  else if (t.dataset.lpos) { state.livePos = t.dataset.lpos; render(false); }
  else if (t.dataset.ppos) {
    state.proj.pos = t.dataset.ppos;
    for (const b of $screen.querySelectorAll('[data-ppos]')) b.setAttribute('aria-pressed', b.dataset.ppos === state.proj.pos);
    filterProj();
  }
  else if (t.id === 'swap') { state.swapped = !state.swapped; rememberSide(state.gid, state.swapped); render(false); }
  else if (t.dataset.pid) { state.sheet = t.dataset.pid; sheetView(); }
  else if (t.hasAttribute('data-close')) { state.sheet = null; sheetView(); }
  else if (t.hasAttribute('data-retry')) {
    const kind = t.dataset.retry;
    if (kind === 'live') loadLive(true);          // keep the numbers on screen while refreshing
    else if (kind === 'proj') loadProj();
    else if (kind === 'lineup') loadLineup();
    else if (state.view === 'game') loadMatch(state.gid);
    else if (state.view === 'player') route();
    else loadHome(state.home && state.home.week);
  }
});
document.addEventListener('submit', (e) => {
  if (e.target.id !== 'lu-user-form') return;
  e.preventDefault();
  findLeagues(e.target.elements.username.value.trim());
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'week') loadHome(+e.target.value);
  else if (e.target.id === 'pweek') { state.proj.week = +e.target.value; loadProj(); }
});
document.addEventListener('input', (e) => { if (e.target.id === 'psearch') { state.proj.q = e.target.value; filterProj(); } });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.sheet) { state.sheet = null; sheetView(); return; }
  if (e.target.matches && e.target.matches('[role="tab"][data-tab]')) {       // ARIA tabs: arrows, Home and End
    const i = TABS.indexOf(state.tab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setTab(TABS[Math.max(0, Math.min(TABS.length - 1, next))], true);
  }
});

// Swipe left or right on a game's body to change tabs. A swipe that starts in something that scrolls sideways (a
// stats table) belongs to that element, and short or mostly vertical moves are ordinary scrolling.
const SWIPE_MIN = 60;
let swipeStart = null;
function scrollsSideways(el, stop) {
  for (; el && el !== stop; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}
$screen.addEventListener('touchstart', (e) => {
  swipeStart = null;
  const body = state.view === 'game' && e.touches.length === 1 && e.target.closest && e.target.closest('.gbody');
  if (!body || scrollsSideways(e.target, body)) return;
  swipeStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
}, { passive: true });
$screen.addEventListener('touchend', (e) => {
  if (!swipeStart) return;
  const t = e.changedTouches[0], dx = t.clientX - swipeStart.x, dy = t.clientY - swipeStart.y;
  swipeStart = null;
  if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < 1.5 * Math.abs(dy)) return;
  const i = TABS.indexOf(state.tab) + (dx < 0 ? 1 : -1);
  if (i >= 0 && i < TABS.length) setTab(TABS[i]);
}, { passive: true });
window.addEventListener('hashchange', route);
// remember where the projections list was, so coming back from a player lands on the same row
$screen.addEventListener('click', (e) => { if (e.target.closest('.prj-row')) state.proj.scroll = $screen.scrollTop; });
loadStatus();
route();
})();
