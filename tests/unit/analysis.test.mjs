// The Analysis tab's sentence writer: real facts, many phrasings, one stable choice per game and week.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

await import('../../public/analysis.js');          // a plain browser script: it puts MBAnalysis on globalThis
const { write } = globalThis.MBAnalysis;

const game = (s) => ({ week: 1, opp: 'X', away: false, s });
const p = (id, name, pos, rating, extra = {}) => ({ id, name, pos, rating, injury: null, games: [], ...extra });
const input = (over = {}) => {
  const off = [p('qb', 'Williams', 'QB', 2.0), p('wr1', 'Moore', 'WR', 9.0), p('wr2', 'Odunze', 'WR', 4.5), p('rb', 'Swift', 'RB', 3.0), p('te', 'Kmet', 'TE', 6.0)];
  const def = [p('dl', 'Oliver', 'DL', 7.5), p('cb1', 'Benford', 'CB', 1.0), p('cb2', 'White', 'CB', 4.5), p('lb', 'Bernard', 'LB', 6.5), p('s', 'Poyer', 'S', 4.5)];
  const pair = (kind, role, o, d) => ({ kind, role, label: role, o, d });
  return {
    gameId: '2026_15_CHI_BUF', week: 15, off: { abbr: 'CHI', nick: 'Bears' }, def: { abbr: 'BUF', nick: 'Bills' },
    matchups: [pair('qb', 'QB', off[0], def[0]), pair('wr', 'WR1', off[1], def[1]), pair('wr', 'WR2', off[2], def[2]), pair('rb', 'RB1', off[3], def[3]), pair('te', 'TE1', off[4], def[4])],
    offense: off, defense: def, drivers: {}, allowed: {},
    ...over,
  };
};
const byRole = (out, role) => out.pairs.find((x) => x.role === role);
const everything = (out) => [out.summary, out.outlook.off, out.outlook.def, ...out.pairs.map((x) => x.text)].join(' ');

describe('analysis sentences', () => {
  test('the same game and week always read the same', () => {
    assert.deepEqual(write(input()), write(input()));
  });

  test('different games and weeks are worded differently', () => {
    for (const vary of [(i) => ({ gameId: `2026_15_G${i}` }), (i) => ({ week: i + 1 })]) {
      const outs = Array.from({ length: 20 }, (_, i) => write(input(vary(i))));
      for (const pick of [(o) => byRole(o, 'WR1').text, (o) => byRole(o, 'QB').text, (o) => o.summary]) {
        assert.ok(new Set(outs.map(pick)).size >= 3, 'expected at least 3 phrasings across 20 games');
      }
    }
  });

  test('the biggest rating gaps lead', () => {
    assert.deepEqual(write(input()).pairs.map((x) => x.role), ['WR1', 'QB', 'RB1', 'TE1', 'WR2']);   // gaps 8, 5.5, 3.5, 1.5, 0
  });

  test('each matchup says one or two things, and never repeats a sentence on the page', () => {
    for (let i = 0; i < 40; i++) {
      const out = write(input({ gameId: `g${i}` }));
      for (const x of out.pairs) assert.ok(x.facts.length >= 1 && x.facts.length <= 2, `${x.role}: ${x.facts.length} facts`);
      const shapes = out.pairs.map((x) => x.text.replace(/Williams|Moore|Odunze|Swift|Kmet|Oliver|Benford|White|Bernard|Poyer|[\d.]+/g, '_'));
      assert.equal(new Set(shapes).size, shapes.length, shapes.join('\n'));
    }
  });

  test('the wording follows the rating: a hard matchup is never sold as a good one', () => {
    for (let i = 0; i < 40; i++) {
      const out = write(input({ gameId: `g${i}` }));
      assert.equal(byRole(out, 'QB').verdict, 'hard');
      assert.equal(byRole(out, 'WR1').verdict, 'easy');
      assert.equal(byRole(out, 'WR2').verdict, 'mid');
      for (const x of out.pairs) assert.equal(x.facts.find((f) => f.type === 'gap')?.tone ?? x.verdict, x.verdict);
    }
  });

  test('what the defense allowed lately is quoted when it stands out', () => {
    const allowed = { WR1: { games: 4, ppr: 22.4, yds: 104, lg: { ppr: 13.1, yds: 66 } } };
    for (let i = 0; i < 20; i++) {
      const x = byRole(write(input({ gameId: `g${i}`, allowed })), 'WR1');
      assert.ok(x.facts.some((f) => f.type === 'allowed'), x.text);
      assert.match(x.text, /Bills/);
      assert.match(x.text, /\b(104|22\.4)\b/);
      assert.match(x.text, /\b4\b/);
    }
  });

  test('an ordinary or one-game sample is not quoted', () => {
    const ordinary = { WR1: { games: 4, ppr: 13.5, yds: 68, lg: { ppr: 13.1, yds: 66 } } };
    const tiny = { WR1: { games: 1, ppr: 30, yds: 150, lg: { ppr: 13.1, yds: 66 } } };
    for (const allowed of [ordinary, tiny]) {
      assert.ok(!byRole(write(input({ allowed })), 'WR1').facts.some((f) => f.type === 'allowed'));
    }
  });

  test('an injury is the first thing said', () => {
    const i = input();
    i.matchups[1].d.injury = { status: 'Questionable', detail: 'Ankle' };
    const x = byRole(write(i), 'WR1');
    assert.equal(x.facts[0].type, 'injury');
    assert.match(x.text, /Benford/);
    assert.match(x.text, /questionable/i);
  });

  test('recent form and projection drivers are used when they are notable', () => {
    const i = input();
    i.matchups[4].o.games = [game({ ppr: 19, recyd: 88 }), game({ ppr: 21, recyd: 92 }), game({ ppr: 17, recyd: 75 })];
    assert.ok(byRole(write(i), 'TE1').facts.some((f) => f.type === 'form'));
    const d = write(input({ drivers: { rb: { market_pct: -9.5 } } }));
    assert.match(byRole(d, 'RB1').text, /9\.5/);
  });

  test('the summary names the hardest and the best spot', () => {
    for (let i = 0; i < 20; i++) {
      const { summary } = write(input({ gameId: `g${i}` }));
      assert.match(summary, /Williams \(QB, 2\.0\)/);
      assert.match(summary, /Moore \(WR, 9\.0\)/);
    }
  });

  test('missing ratings, opponents and history never leak into the text', () => {
    const bare = input();
    for (const x of [...bare.offense, ...bare.defense]) { x.rating = null; delete x.games; }
    const out = write(bare);
    assert.doesNotMatch(everything(out), /undefined|null|NaN/);
    assert.equal(out.summary, 'Ratings are not available for this game yet.');
    assert.doesNotMatch(everything(write(input({ allowed: undefined, drivers: undefined }))), /undefined|null|NaN/);
    assert.deepEqual(write(input({ matchups: [] })).pairs, []);
  });
});
