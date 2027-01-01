/* The Analysis tab's sentences: real facts about each matchup, said in many ways.
 *
 * For every matchup the most notable facts are picked (an injury, what the defense allowed lately, the projection,
 * recent form, the rating gap) and one or two are written out. The wording is chosen from the game, week and matchup,
 * so a screen reads the same on every refresh and differently from game to game. Everything returned is plain text:
 * the caller escapes it. `facts` records what each paragraph is allowed to claim, separately from how it is worded.
 */
(function () {
'use strict';

const f1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
const num = (n) => String(Math.round(n * 10) / 10);
const has = (v) => v !== null && v !== undefined;
const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const verdictOf = (r) => (!has(r) ? 'none' : r <= 3.4 ? 'hard' : r >= 5.0 ? 'easy' : 'mid');   // matches the pill colors

// FNV-1a: a small, stable hash, so a choice depends only on its key.
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
// Picks a phrasing for `key`, skipping any already used on this page.
function chooser(seed) {
  const used = new Set();
  return (bankName, bank, key) => {
    let i = hash(`${seed}|${key}|${bankName}`) % bank.length;
    for (let n = 0; n < bank.length && used.has(`${bankName}:${i}`); n++) i = (i + 1) % bank.length;
    used.add(`${bankName}:${i}`);
    return bank[i];
  };
}

/* ---------- rating gap: always available, and its tone follows the verdict ---------- */
// o = offensive player (or "the offensive line"), d = who he faces.
const GAP = {
  qb: {
    hard: [(o, d) => `${d} and this front should make ${o} hurry.`, (o, d) => `Clean pockets look scarce for ${o} with ${d} coming.`,
      (o, d) => `This is a tough draw for ${o}, starting with ${d} off the edge.`, (o, d) => `Expect ${o} to get rid of it early, because ${d} leads a difficult front.`,
      (o, d) => `${o} has the harder side of this one against ${d} and company.`],
    mid: [(o, d) => `${o} should get a workable pocket, with ${d} the main threat on passing downs.`, (o, d) => `Neither side owns this: ${o} can work, but ${d} will get some looks at him.`,
      (o, d) => `A fair fight up front for ${o}, and ${d} is the one to watch.`, (o, d) => `${o} grades about even here, so ${d}'s third-down rushes could swing it.`,
      (o, d) => `Protection looks adequate for ${o} as long as ${d} is accounted for.`],
    easy: [(o, d) => `${o} grades well here, and ${d} is unlikely to take over.`, (o, d) => `Time to throw should be there for ${o}, even with ${d} across the line.`,
      (o, d) => `This sets up nicely for ${o}; ${d} is the only rusher with much of a case.`, (o, d) => `${o} has room to push the ball against ${d}'s front.`,
      (o, d) => `A comfortable spot for ${o}, provided ${d} is kept quiet.`],
  },
  wr: {
    hard: [(o, d) => `${d} is a tough cover for ${o}.`, (o, d) => `${o} will have to earn every catch against ${d}.`,
      (o, d) => `Windows figure to be tight for ${o} with ${d} in coverage.`, (o, d) => `${d} has the better of this pairing, so ${o} may see fewer clean looks.`,
      (o, d) => `Separation will be hard to find for ${o} opposite ${d}.`],
    mid: [(o, d) => `${o} and ${d} are evenly matched outside.`, (o, d) => `Little separates ${o} and ${d}; volume will decide it.`,
      (o, d) => `${o} can win his share against ${d}, and lose a few too.`, (o, d) => `A coin-flip pairing between ${o} and ${d}.`,
      (o, d) => `${d} should keep ${o} honest without shutting him out.`],
    easy: [(o, d) => `${o} grades above ${d}, so expect targets to be steered this way.`, (o, d) => `${d} could have a long day keeping up with ${o}.`,
      (o, d) => `This is a pairing to attack: ${o} against ${d}.`, (o, d) => `${o} should find space against ${d}.`,
      (o, d) => `The edge outside belongs to ${o} over ${d}.`],
  },
  rb: {
    hard: [(o, d) => `${d} fills gaps quickly, so yards for ${o} will be hard to come by.`, (o, d) => `${o} is running into a stiff front, led by ${d}.`,
      (o, d) => `Between the tackles looks crowded for ${o} with ${d} reading it.`, (o, d) => `${o} may need catches to matter, because ${d} makes the run tough.`,
      (o, d) => `Tough sledding ahead for ${o} against ${d}.`],
    mid: [(o, d) => `${o} should find some room, with ${d} the key run defender.`, (o, d) => `${o} gets an ordinary test from ${d} and the front.`,
      (o, d) => `Yards are there for ${o} if the line can reach ${d}.`, (o, d) => `Nothing tilts far either way for ${o} against ${d}.`,
      (o, d) => `${o} against ${d} looks like a grind-it-out matchup.`],
    easy: [(o, d) => `${o} has a favorable matchup against ${d}, which points to a heavier run share.`, (o, d) => `There should be lanes for ${o} past ${d}.`,
      (o, d) => `${o} looks well placed to move the chains against ${d}.`, (o, d) => `Feeding ${o} makes sense with ${d} the man to beat.`,
      (o, d) => `${d} may struggle to contain ${o}.`],
  },
  te: {
    hard: [(o, d) => `${d} makes ${o} a secondary option in the passing game.`, (o, d) => `${o} should be crowded by ${d} over the middle.`,
      (o, d) => `Quiet is the likely script for ${o} with ${d} on him.`, (o, d) => `${d} is well suited to take ${o} away.`,
      (o, d) => `${o} draws a difficult assignment in ${d}.`],
    mid: [(o, d) => `${o} and ${d} are close, so expect a few contested targets.`, (o, d) => `${o} can be a safety valve, though ${d} will be near.`,
      (o, d) => `An even pairing between ${o} and ${d} over the middle.`, (o, d) => `${d} should make ${o} work for what he gets.`,
      (o, d) => `${o} has a fair chance against ${d}, no more than that.`],
    easy: [(o, d) => `${o} has the better of ${d} and could be a third-down favorite.`, (o, d) => `The middle of the field looks open to ${o} against ${d}.`,
      (o, d) => `${d} is a pairing ${o} can exploit.`, (o, d) => `Look for ${o} near the goal line, where ${d} has the weaker side.`,
      (o, d) => `${o} should be a comfortable target with ${d} trailing.`],
  },
  ol: {
    hard: [(o, d) => `The ${d} grades well against this line, so protection and run lanes will need help.`, (o, d) => `This line is up against it: the ${d} has the stronger grade.`,
      (o, d) => `Expect the ${d} to win its share of snaps here.`, (o, d) => `Extra blockers may be needed to hold off the ${d}.`,
      (o, d) => `The trenches favor the ${d} in this one.`],
    mid: [(o, d) => `The line and the ${d} are close to even.`, (o, d) => `Execution snap by snap decides it between the line and the ${d}.`,
      (o, d) => `Neither the line nor the ${d} has a clear upper hand.`, (o, d) => `Call it a standoff up front against the ${d}.`,
      (o, d) => `The line should hold its own against the ${d}, without dominating.`],
    easy: [(o, d) => `The line grades well against the ${d}, so clean pockets and run lanes are likely.`, (o, d) => `The blockers have the upper hand on the ${d}.`,
      (o, d) => `Push up front should come against the ${d}.`, (o, d) => `This line can control the ${d}.`,
      (o, d) => `Advantage blockers: the ${d} grades below them.`],
  },
};
function gapFact(m) {
  const tone = verdictOf(m.o.rating);
  if (tone === 'none') return null;
  const gap = has(m.d.rating) ? Math.abs(m.o.rating - m.d.rating) : 0;
  return { type: 'gap', tone, score: 0.45 + gap / 20,
    say: (pick, key) => {
      const o = m.kind === 'ol' ? 'the line' : m.o.name, d = m.kind === 'ol' ? m.d.name.toLowerCase() : m.d.name;
      return pick(`gap.${m.kind}.${tone}`, GAP[m.kind][tone], key)(o, d);
    } };
}

/* ---------- injuries ---------- */
const INJURY = [
  (n, s) => `${n} is listed as ${s}, so check his status before kickoff.`, (n, s) => `Watch the injury report: ${n} is ${s}.`,
  (n, s) => `${n} carries a ${s} tag into this one.`, (n, s) => `One catch here: ${n} is ${s}.`, (n, s) => `Health is a factor, with ${n} marked ${s}.`,
];
function injuryFact(m) {
  const who = m.o.injury ? m.o : m.d.injury ? m.d : null;
  if (!who) return null;
  const status = who.injury.status.toLowerCase();
  return { type: 'injury', player: who.name, status, score: 2, say: (pick, key) => pick('injury', INJURY, key)(who.name, status) };
}

/* ---------- what the defense allowed lately ---------- */
const ROLE_NAME = { QB: 'quarterbacks', RB1: 'lead backs', WR1: 'No. 1 receivers', WR2: 'No. 2 receivers', TE1: 'starting tight ends' };
// [stat, label, how far from the league average counts as standing out]
const ALLOWED_STATS = { QB: [['sk', 'sacks'], ['pyd', 'passing yards'], ['ppr', 'fantasy points']],
  other: [['yds', 'yards'], ['ppr', 'fantasy points']] };
const ALLOWED = {
  more: [
    (t, v, unit, role, n, lg) => `The ${t} have given up ${v} ${unit} a game to ${role} over their last ${n}, against a league average of ${lg}.`,
    (t, v, unit, role, n, lg) => `Lately ${role} have averaged ${v} ${unit} against the ${t} (last ${n} games; the league norm is ${lg}).`,
    (t, v, unit, role, n, lg) => `Across ${n} recent games, the ${t} allowed ${role} ${v} ${unit} each time out, well above the usual ${lg}.`,
    (t, v, unit, role, n, lg) => `${v} ${unit} a game: that is what the ${t} let ${role} have across their past ${n}, where ${lg} is typical.`,
  ],
  fewer: [
    (t, v, unit, role, n, lg) => `The ${t} have held ${role} to ${v} ${unit} a game over their last ${n}, under the league's ${lg}.`,
    (t, v, unit, role, n, lg) => `Lately ${role} have managed only ${v} ${unit} against the ${t} (last ${n} games; the league norm is ${lg}).`,
    (t, v, unit, role, n, lg) => `Across ${n} recent games, the ${t} limited ${role} to ${v} ${unit} each time out, below the usual ${lg}.`,
    (t, v, unit, role, n, lg) => `Just ${v} ${unit} a game: the ${t} have kept ${role} there across their past ${n}, where ${lg} is typical.`,
  ],
  // a sack is forced rather than allowed, so it gets its own wording
  sacks: [
    (t, v, n, lg) => `The ${t} have sacked quarterbacks ${v} times a game over their last ${n}; the league average is ${lg}.`,
    (t, v, n, lg) => `Opposing passers have gone down ${v} times a game against the ${t} in their past ${n} (typical is ${lg}).`,
    (t, v, n, lg) => `Over ${n} recent games the ${t} averaged ${v} sacks, next to a league norm of ${lg}.`,
  ],
};
function allowedFact(m, input) {
  const a = input.allowed && input.allowed[m.role];
  if (!a || !a.lg || a.games < 2) return null;
  let best = null;
  for (const [k, unit] of ALLOWED_STATS[m.role] || ALLOWED_STATS.other) {
    if (!has(a[k]) || !a.lg[k]) continue;
    const off = (a[k] - a.lg[k]) / a.lg[k];
    if (Math.abs(off) >= 0.2 && (!best || Math.abs(off) > Math.abs(best.off))) best = { k, unit, off };
  }
  if (!best) return null;
  const { k, unit, off } = best, value = a[k], league = a.lg[k], role = ROLE_NAME[m.role], team = input.def.nick;
  return { type: 'allowed', stat: k, value, league, games: a.games, score: 0.6 + Math.min(1, Math.abs(off)),
    say: (pick, key) => (k === 'sk'
      ? pick('allowed.sacks', ALLOWED.sacks, key)(team, num(value), a.games, num(league))
      : pick(`allowed.${off > 0 ? 'more' : 'fewer'}`, off > 0 ? ALLOWED.more : ALLOWED.fewer, key)(team, num(value), unit, role, a.games, num(league))) };
}

/* ---------- the projection's own drivers ---------- */
const DRIVERS = {
  market_up: [(o, v) => `The betting line lifts ${o}'s projection by ${v}%.`, (o, v) => `Oddsmakers expect scoring here, worth ${v}% more for ${o}.`, (o, v) => `${o} gets a ${v}% bump from the betting market.`],
  market_dn: [(o, v) => `The betting line trims ${o}'s projection by ${v}%.`, (o, v) => `Oddsmakers expect a lean day, costing ${o} ${v}%.`, (o, v) => `${o} loses ${v}% to the betting market.`],
  matchup_up: [(o, v) => `Our model adds ${v}% to ${o} for this matchup.`, (o, v) => `The matchup alone is worth ${v}% extra in ${o}'s projection.`, (o, v) => `${o}'s projection rises ${v}% on the opponent.`],
  matchup_dn: [(o, v) => `Our model takes ${v}% off ${o} for this matchup.`, (o, v) => `The opponent alone costs ${o} ${v}% in the projection.`, (o, v) => `${o}'s projection drops ${v}% on the matchup.`],
};
function driverFact(m, input) {
  const d = input.drivers && input.drivers[m.o.id];
  if (!d) return null;
  const found = [['market', d.market_pct, 5], ['matchup', d.matchup_pct, 3]]
    .filter(([, v, min]) => has(v) && Math.abs(v) >= min).sort((a, b) => Math.abs(b[1]) / b[2] - Math.abs(a[1]) / a[2])[0];
  if (!found) return null;
  const [name, value, min] = found, dir = `${name}_${value > 0 ? 'up' : 'dn'}`;
  return { type: 'driver', driver: name, value, score: 0.5 + Math.min(0.5, Math.abs(value) / (min * 5)),
    say: (pick, key) => pick(`driver.${dir}`, DRIVERS[dir], key)(m.o.name, num(Math.abs(value))) };
}

/* ---------- recent form ---------- */
// [hot at or above, cold at or below] PPR a game
const FORM_LIMITS = { qb: [20, 12], rb: [16, 7], wr: [15, 7], te: [12, 5] };
const FORM = {
  hot: [(o, v, n) => `${o} arrives hot, averaging ${v} PPR points over his last ${n}.`, (o, v, n) => `Form favors ${o}: ${v} points a game across ${n} outings.`,
    (o, v, n) => `${o} has been productive, at ${v} PPR per game in his past ${n}.`, (o, v, n) => `Riding a good run, ${o} has put up ${v} a game lately (${n} games).`],
  cold: [(o, v, n) => `${o} has been quiet, averaging ${v} PPR points over his last ${n}.`, (o, v, n) => `Recent form is a worry: ${o} at ${v} points a game across ${n} outings.`,
    (o, v, n) => `${o} is searching for a spark after ${v} PPR per game in his past ${n}.`, (o, v, n) => `Production has dipped for ${o}, just ${v} a game lately (${n} games).`],
};
const SACKER = [(d, v, n) => `${d} has ${v} sacks in his last ${n} games.`, (d, v, n) => `Keep an eye on ${d}, with ${v} sacks across ${n} recent outings.`,
  (d, v, n) => `${d} has been getting home: ${v} sacks in ${n} games.`];
const BALLHAWK = [(d, v, n) => `${d} has broken up ${v} passes in his last ${n} games.`, (d, v, n) => `${d} has been around the ball, with ${v} pass breakups in ${n} games.`,
  (d, v, n) => `Quarterbacks have tested ${d} at their cost: ${v} passes defended in ${n}.`];
const lastThree = (p) => ((p && p.games) || []).slice(0, 3);
function formFact(m) {
  const limits = FORM_LIMITS[m.kind], games = lastThree(m.o).filter((g) => has(g.s.ppr));
  if (!limits || games.length < 2) return null;
  const v = avg(games.map((g) => g.s.ppr));
  const dir = v >= limits[0] ? 'hot' : v <= limits[1] ? 'cold' : null;
  if (!dir) return null;
  return { type: 'form', direction: dir, value: v, games: games.length, score: 0.7,
    say: (pick, key) => pick(`form.${dir}`, FORM[dir], key)(m.o.name, f1(v), games.length) };
}
function defenderFact(m) {
  const games = lastThree(m.d);
  if (m.d.group || games.length < 2) return null;
  const total = (k) => games.reduce((s, g) => s + (g.s[k] || 0), 0);
  const sacks = m.kind === 'qb' ? total('sck') : 0, breakups = m.kind === 'wr' || m.kind === 'te' ? total('pd') : 0;
  const found = sacks >= 2 ? ['sacks', sacks, SACKER] : breakups >= 3 ? ['breakups', breakups, BALLHAWK] : null;
  if (!found) return null;
  const [stat, v, bank] = found;
  return { type: 'defender', stat, value: v, games: games.length, score: 0.75, say: (pick, key) => pick(`def.${stat}`, bank, key)(m.d.name, num(v), games.length) };
}

/* ---------- putting a page together ---------- */
const SECOND_FACT = 0.55;   // a second sentence has to earn its place
function matchupText(m, input, pick) {
  const key = `${m.kind}.${m.role}`;
  const found = [injuryFact(m), allowedFact(m, input), defenderFact(m), formFact(m), driverFact(m, input), gapFact(m)]
    .filter(Boolean).sort((a, b) => b.score - a.score);
  const chosen = found.slice(0, 1).concat(found.slice(1, 2).filter((f) => f.score >= SECOND_FACT));
  const text = chosen.map((f) => f.say(pick, key)).join(' ');
  return { text, facts: chosen.map(({ say, score, ...fact }) => fact) };
}
const gapOf = (m) => (has(m.o.rating) && has(m.d.rating) ? Math.abs(m.o.rating - m.d.rating) : -1);

const SUMMARY = [
  (o, d, v, w, b) => `The ${o} offense averages ${v} out of 10 against the ${d} defense. The toughest assignment is ${w}; the one to target is ${b}.`,
  (o, d, v, w, b) => `Start with ${b}, the best opening for the ${o}. ${w} has the hardest job, and as a group they rate ${v} against the ${d}.`,
  (o, d, v, w, b) => `Against the ${d}, the ${o} offense rates ${v} overall. ${b} has the most to gain, ${w} the most to overcome.`,
  (o, d, v, w, b) => `${w} draws the short straw against the ${d}, while ${b} gets the friendliest look. Team average for the ${o}: ${v}.`,
  (o, d, v, w, b) => `The clearest path for the ${o} runs through ${b}. Their sternest test is at ${w}, with the offense averaging ${v} against the ${d}.`,
  (o, d, v, w, b) => `On the whole the ${o} grade ${v} out of 10 here. ${b} stands to benefit; ${w} meets the most resistance from the ${d}.`,
];
const OUTLOOK = {
  hard: [(o) => `A hard week on average against ${o}.`, (o) => `Mostly uphill against ${o}.`, (o) => `${o} have the better grades, man for man.`, (o) => `Tough going against ${o}, on balance.`],
  mid: [(o) => `Close to even on average against ${o}.`, (o) => `A balanced draw against ${o}.`, (o) => `Little in it against ${o}, on balance.`, (o) => `A mix of good and bad spots against ${o}.`],
  easy: [(o) => `A favorable week on average against ${o}.`, (o) => `Plenty to like against ${o}.`, (o) => `Holding the better grades over ${o}, on balance.`, (o) => `A friendly draw against ${o}.`],
};

function write(input) {
  const pick = chooser(`${input.gameId}|${input.week}|${input.off.abbr}`);
  const rated = (a) => a.filter((p) => has(p.rating));
  const mean = (a) => (rated(a).length ? avg(rated(a).map((p) => p.rating)) : null);
  const outlook = (a, other, key) => {
    const v = mean(a);
    return v === null ? 'No ratings yet.' : pick(`outlook.${verdictOf(v)}`, OUTLOOK[verdictOf(v)], key)(`the ${other}`).replace(/^the /, 'The ');
  };
  const sorted = rated(input.offense).sort((a, b) => a.rating - b.rating);       // hardest (lowest) first
  const spot = (p) => `${p.name} (${p.pos}, ${f1(p.rating)})`;
  const summary = sorted.length
    ? pick('summary', SUMMARY, 'summary')(input.off.nick, input.def.nick, f1(mean(input.offense)), spot(sorted[0]), spot(sorted[sorted.length - 1]))
    : 'Ratings are not available for this game yet.';
  // biggest gaps first: those are written first too, so they get first choice of phrasing
  const pairs = [...input.matchups].sort((a, b) => gapOf(b) - gapOf(a))
    .map((m) => ({ ...m, verdict: verdictOf(m.o.rating), ...matchupText(m, input, pick) }))
    .map((x) => ({ ...x, text: x.text || 'Not enough data on this matchup yet.' }));
  return { summary, outlook: { off: outlook(input.offense, input.def.nick, 'off'), def: outlook(input.defense, input.off.nick, 'def') }, pairs };
}

globalThis.MBAnalysis = { write };
}());
