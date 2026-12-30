// Confirms the live-stats parser against a REAL ESPN game.
//   npm run check:live                 uses the first game on the current scoreboard
//   npm run check:live -- 401873126    a specific ESPN event id (the espn_id column in the games table)
import { fetchScoreboard, fetchSummary, parseScoreboard, parseSummary, pprOf } from '../api/_espn.js';

try {
  let id = process.argv[2];
  if (!id) {
    const games = parseScoreboard(await fetchScoreboard());
    if (!games.length) throw new Error('The scoreboard is empty.');
    id = (games.find((g) => g.status.state === 'in') || games.find((g) => g.status.state === 'post') || games[0]).espnId;
  }
  const raw = await fetchSummary(id);
  const s = parseSummary(raw);
  console.log(`Event ${id}: ${s.status.state} (${s.status.detail}), seconds left: ${s.remaining}`);
  console.log('Teams:', s.teams.map((t) => `${t.abbr} ${t.homeAway} ${t.score}`).join(' | '));
  const cats = (raw.boxscore?.players || []).flatMap((t) => (t.statistics || []).map((c) => `${c.name}[${(c.labels || []).join(',')}]`));
  console.log('Categories ESPN sent:', [...new Set(cats)].join('  '));
  const top = s.players.map((p) => ({ name: p.name, side: p.homeAway, ppr: pprOf(p.stats), stats: JSON.stringify(p.stats) })).sort((a, b) => b.ppr - a.ppr).slice(0, 8);
  console.table(top);
  const bad = s.players.length === 0 && s.status.state !== 'pre';
  if (bad) throw new Error('No fantasy players parsed. ESPN may have changed its format. Compare the categories above with CATEGORIES in api/_espn.js.');
  console.log('OK: compare a few lines above with the box score on espn.com.');
} catch (e) {
  console.error('FAILED:', e.message);
  process.exit(1);
}
