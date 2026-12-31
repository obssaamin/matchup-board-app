// Lineup logic with no network or database: league scoring, slot eligibility, start/sit suggestions, win chance.
// Used by api/lineup.js and tested on its own in tests/unit/lineup.test.mjs.

const r1 = (n) => Math.round(n * 10) / 10;

// ---- league scoring -----------------------------------------------------------------------------
// Our projections are full PPR with 4-point passing touchdowns. A league's own reception and passing-touchdown values
// are applied to the projected stat line; other custom rules (bonuses, return yards) are not modelled.
export function scoringOf(s = {}) {
  s = s || {};
  const rec = Number.isFinite(Number(s.rec)) && s.rec !== undefined ? Number(s.rec) : 1;
  const passTd = Number.isFinite(Number(s.pass_td)) && s.pass_td !== undefined ? Number(s.pass_td) : 4;
  const label = rec === 1 ? 'PPR' : rec === 0.5 ? 'Half PPR' : rec === 0 ? 'Standard' : `${rec} PPR`;
  return { rec, passTd, label };
}

export function leaguePoints(ppr, line, grp, scoring) {
  if (ppr === null || ppr === undefined) return null;
  if (grp === 'K' || grp === 'DST') return r1(ppr);
  const l = line || {};
  return r1(Math.max(0, ppr + (scoring.rec - 1) * (l.rec || 0) + (scoring.passTd - 4) * (l.ptd || 0)));
}

// ---- slots --------------------------------------------------------------------------------------
const NOT_STARTING = new Set(['BN', 'IR', 'TAXI']);
export const slotsOf = (positions) => (positions || []).filter((p) => !NOT_STARTING.has(p));

const SLOT_POS = {
  QB: ['QB'], RB: ['RB'], WR: ['WR'], TE: ['TE'], K: ['K'], DEF: ['DEF'],
  FLEX: ['RB', 'WR', 'TE'], WRRB_FLEX: ['RB', 'WR'], REC_FLEX: ['WR', 'TE'], SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'],
};
export const eligible = (slot, pos) => !!(SLOT_POS[slot] && SLOT_POS[slot].includes(pos));

// ---- start/sit ----------------------------------------------------------------------------------
export const SWAP_MIN = 1.5;          // projected points a move must add to be worth suggesting

// The set of bench-for-starter moves that adds the most projected points. A player whose game has started is locked,
// an Out player is worth nothing where he stands and is never brought in. Rosters are small, so a full search is fine.
export function suggestSwaps(starters, bench) {
  const value = (p) => (p.out ? 0 : p.proj || 0);
  const options = starters.map((s) => (s.empty || s.locked ? [] : bench
    .map((b, j) => ({ j, b, gain: r1(value(b) - value(s)) }))
    .filter(({ b, gain }) => !b.locked && !b.out && b.proj !== null && b.proj !== undefined && eligible(s.slot, b.pos) && gain >= SWAP_MIN)));
  let best = { total: 0, picks: [] };
  const used = new Set();
  (function search(i, total, picks) {
    if (i === starters.length) { if (total > best.total + 1e-9) best = { total, picks: [...picks] }; return; }
    search(i + 1, total, picks);
    for (const o of options[i]) {
      if (used.has(o.j)) continue;
      used.add(o.j); picks.push({ i, ...o });
      search(i + 1, total + o.gain, picks);
      picks.pop(); used.delete(o.j);
    }
  })(0, 0, []);
  return best.picks.map(({ i, b, gain }) => ({ start: b, sit: starters[i], slot: starters[i].slot, gain }));
}

// ---- totals -------------------------------------------------------------------------------------
// Chance that one side outscores the other, treating each total as normal. Shown as a whole percent, 1 to 99.
export function winChance(mine, mySd, theirs, theirSd) {
  const sd = Math.sqrt(mySd * mySd + theirSd * theirSd);
  const p = sd > 0 ? 0.5 * (1 + erf((mine - theirs) / (sd * Math.SQRT2))) : mine > theirs ? 1 : mine < theirs ? 0 : 0.5;
  return Math.min(99, Math.max(1, Math.round(p * 100)));
}
function erf(x) {     // Abramowitz and Stegun 7.1.26, accurate to about 1e-7
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}

export const record = (s = {}) => `${s.wins || 0}-${s.losses || 0}${s.ties ? `-${s.ties}` : ''}`;

// ---- alerts -------------------------------------------------------------------------------------
// Things to fix before kickoff, most urgent first.
export function alertsFor(starters, bench) {
  const out = [];
  for (const p of starters) if (!p.empty && p.out) out.push({ type: 'out', tone: 'bad', slot: p.slot, player: p.name, text: `${p.name} is ${p.injury || 'out'} and in your ${p.slot} slot.` });
  for (const p of starters) if (!p.empty && p.bye) out.push({ type: 'bye', tone: 'bad', slot: p.slot, player: p.name, text: `${p.name} has no game this week.` });
  for (const p of starters) if (p.empty) out.push({ type: 'empty', tone: 'bad', slot: p.slot, text: `Your ${p.slot} slot is empty.` });
  for (const p of starters) {
    if (!p.empty && !p.out && p.injury && p.injury !== 'Out') out.push({ type: 'questionable', tone: 'warn', slot: p.slot, player: p.name, text: `${p.name} is ${p.injury}.` });
  }
  for (const s of suggestSwaps(starters, bench)) {
    out.push({ type: 'swap', tone: 'tip', slot: s.slot, player: s.start.name, text: `Start ${s.start.name} over ${s.sit.name} (+${s.gain.toFixed(1)} projected).` });
  }
  return out;
}
