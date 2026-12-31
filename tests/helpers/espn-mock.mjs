// Replaces fetch for ESPN's hosts inside the server process, so live tests never reach the real feed.
// Event 401 is CHI @ BUF in the 3rd quarter. Set ESPN_MOCK=down to simulate an outage.
const ESPN = /^https:\/\/site(\.web)?\.api\.espn\.com\//;
const athlete = (id, name, stats) => ({ athlete: { id, displayName: name }, stats });

export const SUMMARY_401 = {
  header: { competitions: [{ status: { clock: 261, displayClock: '4:21', period: 3, type: { state: 'in', detail: '4:21 - 3rd Quarter' } },
    competitors: [{ homeAway: 'home', score: '17', team: { id: '2', abbreviation: 'BUF' } }, { homeAway: 'away', score: '21', team: { id: '3', abbreviation: 'CHI' } }] }] },
  boxscore: { players: [
    { team: { id: '2' }, statistics: [
      { name: 'passing', labels: ['C/ATT', 'YDS', 'TD', 'INT'], athletes: [athlete('3918298', 'Josh Allen', ['18/27', '245', '2', '1'])] },
      { name: 'rushing', labels: ['CAR', 'YDS', 'TD'], athletes: [athlete('3918298', 'Josh Allen', ['5', '31', '1']), athlete('88', 'James Cook', ['12', '64', '0'])] },
    ] },
    { team: { id: '3' }, statistics: [
      { name: 'passing', labels: ['C/ATT', 'YDS', 'TD', 'INT'], athletes: [athlete('4431611', 'Caleb Williams', ['20/30', '260', '2', '0'])] },
      { name: 'receiving', labels: ['REC', 'YDS', 'TD', 'TGTS'], athletes: [athlete('3915416', 'DJ Moore', ['6', '98', '1', '8'])] },
    ] },
  ] },
};
export const SCOREBOARD = { events: [{ id: '401', status: { period: 3, displayClock: '4:21', type: { state: 'in', detail: '4:21 - 3rd' } },
  competitions: [{ competitors: [{ homeAway: 'home', score: '17', team: { abbreviation: 'BUF' } }, { homeAway: 'away', score: '21', team: { abbreviation: 'CHI' } }] }] }] };

export function installEspnMock() {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (!ESPN.test(u)) return real(url, opts);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (process.env.ESPN_MOCK === 'down') return json({ error: 'down' }, 503);
    if (u.includes('/scoreboard')) return json(SCOREBOARD);
    if (u.includes('/summary?event=401')) return json(SUMMARY_401);
    return json({ error: 'not found' }, 404);
  };
}
