// Run with: npm test
// These tests use a fixture shaped like ESPN's documented summary payload (boxscore.players[].statistics[] with
// labels and athletes[].stats). They cannot prove ESPN has not changed its format: run `npm run check:live -- <event id>`
// against a real game to confirm the parser still matches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSummary, parseStatus, remainingSeconds, pprOf, normName, parseScoreboard } from '../../api/_espn.js';

const athlete = (id, name, stats) => ({ athlete: { id, displayName: name }, stats });
const fixture = {
  header: { competitions: [{ status: { clock: 261, displayClock: '4:21', period: 3, type: { state: 'in', detail: '4:21 - 3rd Quarter', name: 'STATUS_IN_PROGRESS' } },
    competitors: [{ homeAway: 'home', score: '17', team: { id: '2', abbreviation: 'BUF' } }, { homeAway: 'away', score: '21', team: { id: '3', abbreviation: 'CHI' } }] }] },
  boxscore: { players: [
    { team: { id: '2' }, statistics: [
      { name: 'passing', labels: ['C/ATT', 'YDS', 'AVG', 'TD', 'INT', 'SACKS', 'QBR', 'RTG'], athletes: [athlete('3918298', 'Josh Allen', ['18/27', '245', '9.1', '2', '1', '2-14', '70.1', '98.2'])] },
      { name: 'rushing', labels: ['CAR', 'YDS', 'AVG', 'TD', 'LONG'], athletes: [athlete('3918298', 'Josh Allen', ['5', '31', '6.2', '1', '14']), athlete('4379399', 'James Cook', ['12', '64', '5.3', '0', '17'])] },
      { name: 'receiving', labels: ['REC', 'YDS', 'AVG', 'TD', 'LONG', 'TGTS'], athletes: [athlete('4379399', 'James Cook', ['3', '22', '7.3', '0', '12', '4'])] },
      { name: 'fumbles', labels: ['FUM', 'LOST', 'REC'], athletes: [athlete('4379399', 'James Cook', ['1', '1', '0'])] },
      { name: 'defensive', labels: ['TOT', 'SOLO'], athletes: [athlete('999', 'Some Linebacker', ['7', '5'])] },
    ] },
  ] },
};

test('status and clock', () => {
  const s = parseSummary(fixture);
  assert.equal(s.status.state, 'in');
  assert.equal(s.status.period, 3);
  assert.equal(s.status.clock, 261);
  assert.equal(s.remaining, 900 + 261);          // rest of the 3rd quarter plus the 4th
  assert.deepEqual(s.teams.map((t) => [t.homeAway, t.score]), [['home', 17], ['away', 21]]);
});

test('reads stats by label, merges categories per athlete, ignores defenders', () => {
  const { players } = parseSummary(fixture);
  const by = Object.fromEntries(players.map((p) => [p.espnId, p]));
  assert.equal(by['999'], undefined);                       // defenders never enter the list
  assert.deepEqual(by['3918298'].stats.pass, { cmp: 18, att: 27, yds: 245, td: 2, int: 1 });
  assert.deepEqual(by['3918298'].stats.rush, { car: 5, yds: 31, td: 1 });
  assert.deepEqual(by['4379399'].stats.rec, { rec: 3, tgt: 4, yds: 22, td: 0 });
  assert.equal(by['4379399'].homeAway, 'home');
});

test('a different column order does not shift the values', () => {
  const reordered = structuredClone(fixture);
  const rush = reordered.boxscore.players[0].statistics[1];
  rush.labels = ['TD', 'YDS', 'CAR', 'AVG', 'LONG'];
  rush.athletes = [athlete('4379399', 'James Cook', ['2', '64', '12', '5.3', '17'])];
  const cook = parseSummary(reordered).players.find((p) => p.espnId === '4379399');
  assert.deepEqual(cook.stats.rush, { car: 12, yds: 64, td: 2 });
});

test('PPR scoring', () => {
  // Allen: 245*.04 + 2*4 - 2 + 31*.1 + 6 = 9.8 + 8 - 2 + 3.1 + 6 = 24.9
  const by = Object.fromEntries(parseSummary(fixture).players.map((p) => [p.espnId, p]));
  assert.equal(pprOf(by['3918298'].stats), 24.9);
  // Cook: 64*.1 + 3 + 22*.1 - 2 (lost fumble) = 6.4 + 3 + 2.2 - 2 = 9.6
  assert.equal(pprOf(by['4379399'].stats), 9.6);
  assert.equal(pprOf({}), 0);
});

test('time remaining', () => {
  assert.equal(remainingSeconds({ state: 'pre' }), 3600);
  assert.equal(remainingSeconds({ state: 'post' }), 0);
  assert.equal(remainingSeconds({ state: 'in', period: 1, clock: 900 }), 3600);
  assert.equal(remainingSeconds({ state: 'in', period: 4, clock: 120 }), 120);
  assert.equal(remainingSeconds({ state: 'in', period: 5, clock: 300 }), 300);    // overtime: only the clock
  assert.equal(remainingSeconds({ state: 'in', period: null, clock: null }), null); // unknown stays unknown
  assert.equal(parseStatus({ displayClock: '12:05', period: 2, type: { state: 'in' } }).clock, 725);
});

test('names match across suffixes and punctuation', () => {
  assert.equal(normName('Odell Beckham Jr.'), normName('Odell Beckham'));
  assert.equal(normName("D'Andre Swift"), normName('DAndre Swift'));
});

test('empty or odd payloads do not throw', () => {
  for (const bad of [{}, null, { boxscore: {} }, { boxscore: { players: [{ team: {}, statistics: [{ name: 'passing' }] }] } }]) {
    const s = parseSummary(bad);
    assert.deepEqual(s.players, []);
  }
  assert.deepEqual(parseScoreboard({}), []);
});

test('scoreboard', () => {
  const sb = parseScoreboard({ events: [{ id: '401873126', status: { displayClock: '0:00', period: 4, type: { state: 'post' } },
    competitions: [{ competitors: [{ homeAway: 'home', score: '31', team: { abbreviation: 'BUF' } }, { homeAway: 'away', score: '24', team: { abbreviation: 'CHI' } }] }] }] });
  assert.equal(sb[0].espnId, '401873126');
  assert.equal(sb[0].status.state, 'post');
  assert.deepEqual([sb[0].home.score, sb[0].away.score], [31, 24]);
});
