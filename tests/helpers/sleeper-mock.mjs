// Replaces fetch for Sleeper's API inside the server process. One user ("testcoach"), one half-PPR league (9001)
// with three teams; testcoach's team (roster 1) plays "Rival" (roster 2) in week 15. Player ids match the
// sleeper_players rows in tests/helpers/seed.mjs. ESPN_MOCK=down style switch: SLEEPER_MOCK=down.
const SLEEPER = /^https:\/\/api\.sleeper\.app\/v1/;

export const LEAGUE = {
  league_id: '9001', name: 'Test League', season: '2026', status: 'in_season', total_rosters: 3,
  roster_positions: ['QB', 'RB', 'RB', 'WR', 'WR', 'TE', 'FLEX', 'K', 'DEF', 'BN', 'BN', 'BN', 'BN', 'BN'],
  scoring_settings: { rec: 0.5, pass_td: 4 },
};
export const ROSTERS = [
  { roster_id: 1, owner_id: '111', settings: { wins: 9, losses: 5, ties: 0 },
    starters: ['1001', '1002', '1003', '1004', '1005', '1006', '1007', '1008', 'MIA'],
    players: ['1001', '1002', '1003', '1004', '1005', '1006', '1007', '1008', 'MIA', '1009', '1010', '1011', '99999'] },
  { roster_id: 2, owner_id: '222', settings: { wins: 8, losses: 6, ties: 0 },
    starters: ['1013', '1014', '1015', '1016', '1017', '1018', '1019', '1020', 'BUF'],
    players: ['1013', '1014', '1015', '1016', '1017', '1018', '1019', '1020', 'BUF'] },
  { roster_id: 3, owner_id: '333', settings: { wins: 2, losses: 12, ties: 0 }, starters: [], players: [] },
];
export const USERS = [
  { user_id: '111', display_name: 'testcoach', metadata: { team_name: "Coach's Corner" } },
  { user_id: '222', display_name: 'Rival', metadata: {} },
  { user_id: '333', display_name: 'Third', metadata: { team_name: 'Basement' } },
];
export const MATCHUPS_15 = [
  { roster_id: 1, matchup_id: 1, points: 31.3, players_points: { 1001: 24.9, 1002: 6.4 } },
  { roster_id: 2, matchup_id: 1, points: 23.6, players_points: { 1013: 23.6, 1016: 0 } },
  { roster_id: 3, matchup_id: 2, points: 0, players_points: {} },
];

export function installSleeperMock() {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (!SLEEPER.test(u)) return real(url, opts);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (process.env.SLEEPER_MOCK === 'down') return json({ error: 'down' }, 503);
    const path = u.replace(SLEEPER, '');
    if (path === '/user/testcoach') return json({ user_id: '111', username: 'testcoach', display_name: 'testcoach', avatar: null });
    if (path.startsWith('/user/') && !path.includes('/leagues/')) return json(null);
    if (path === '/user/111/leagues/nfl/2026') return json([LEAGUE]);
    if (path === '/league/9001') return json(LEAGUE);
    if (path === '/league/9001/rosters') return json(ROSTERS);
    if (path === '/league/9001/users') return json(USERS);
    if (path === '/league/9001/matchups/15') return json(MATCHUPS_15);
    if (path.startsWith('/league/9001/matchups/')) return json([]);
    if (path.startsWith('/league/')) return json(null);
    return json(null, 404);
  };
}
