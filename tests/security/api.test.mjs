// Security tests against the running stack: injection, traversal, information leaks, and what the API exposes.
// Tests marked `todo` describe a known gap: they run and report, but do not fail the build until the gap is fixed.
// Remove the `todo` option once the fix lands, and the test then guards it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { useStack, skip } from '../helpers/stack.mjs';
import { startServer } from '../helpers/server.mjs';
import { LIVE_GAME } from '../helpers/seed.mjs';

const INJECTIONS = [
  "' OR '1'='1", "'; DROP TABLE games; --", '1; select pg_sleep(3)', "2026_15_CHI_BUF' --", '1 UNION SELECT * FROM players',
  '$1', '%00', '../../etc/passwd', '<script>alert(1)</script>', 'x'.repeat(10000), '{"$gt":""}', '😀',
];
const PARAMS = [['/api/games', 'week'], ['/api/games', 'season'], ['/api/match', 'game'], ['/api/live', 'game'], ['/api/player', 'id'],
  ['/api/player?id=BUF-QB', 'week'], ['/api/projections', 'pos'], ['/api/projections', 'week'],
  ['/api/lineup', 'user'], ['/api/lineup', 'league'], ['/api/lineup?league=9001', 'roster'], ['/api/lineup?league=9001&roster=1', 'week']];

describe('security: API', { skip }, () => {
  const s = useStack();

  test('injection payloads in every parameter never cause a server error or a slow query', async () => {
    for (const [path, key] of PARAMS) {
      for (const bad of INJECTIONS) {
        const sep = path.includes('?') ? '&' : '?';
        const t = performance.now();
        const r = await s.get(`${path}${sep}${key}=${encodeURIComponent(bad)}`);
        assert.ok(r.status < 500, `${path} ${key}=${bad.slice(0, 30)} -> ${r.status} ${r.text.slice(0, 120)}`);
        assert.ok(performance.now() - t < 2500, `${path} ${key}=${bad.slice(0, 30)} was slow (time-based injection?)`);
      }
    }
  });

  test('the data is intact after the injection run', async () => {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await c.connect();
    const n = (await c.query('select (select count(*) from games)::int as g, (select count(*) from teams)::int as t')).rows[0];
    await c.end();
    assert.deepEqual(n, { g: 3, t: 4 });
  });

  test('static file server never serves files outside public/', async () => {
    for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/%2e%2e%2f%2e%2e%2fetc%2fpasswd', '/....//package.json',
      '/api/../dev-server.mjs', '/api/%2e%2e/dev-server', '/api/..%2f..%2fdev-server', '/.env', '/%2e%2e/.env', '/db/schema.sql']) {
      const r = await fetch(s.url + p, { redirect: 'manual' }).then(async (x) => ({ status: x.status, text: await x.text() }));
      assert.doesNotMatch(r.text, /"name": "matchup-board"|root:x:0|create table|DATABASE_URL|createServer/, p);
    }
  });

  test('HTML in stored data is returned as data, not markup the API decorates', async () => {
    const r = await s.get('/api/projections?pos=WR');
    const evil = r.json.players.find((p) => p.id === 'NE-WR1');
    assert.match(evil.name, /<img src=x/, 'the API returns the raw string; the frontend must escape it (see tests/e2e)');
    assert.match(r.headers['content-type'], /^application\/json/, 'never served as text/html');
  });

  test('no CORS headers: other sites cannot read the API from a browser', async () => {
    const r = await s.get('/api/games', { headers: { origin: 'https://evil.example' } });
    assert.equal(r.headers['access-control-allow-origin'], undefined);
  });

  test('error responses are not cached at the edge', async () => {
    for (const p of ['/api/match', '/api/live?game=nope', '/api/player?id=zzz']) {
      assert.equal((await s.get(p)).headers['cache-control'], 'no-store', p);
    }
  });

  test('a NUL byte in a text parameter is a 400, not a database error', { todo: 'Postgres rejects 0x00 in text: validate ids (e.g. /^[\\w:-]{1,40}$/) before querying' }, async () => {
    for (const p of ['/api/match?game=%00', '/api/live?game=%00', '/api/player?id=%00']) {
      const r = await s.get(p);
      assert.ok(r.status === 400 || r.status === 404, `${p} -> ${r.status} ${r.text}`);
    }
  });

  test('server errors do not reveal database details to the client', { todo: 'handlers send e.message on 500: return a generic message and log the detail' }, async () => {
    const bad = await startServer({ env: { DATABASE_URL_TEST: 'postgresql://postgres@127.0.0.1:5433/does_not_exist' } });
    try {
      const r = await fetch(bad.url + '/api/games');
      const body = await r.text();
      assert.equal(r.status, 500);
      assert.doesNotMatch(body, /database|relation|column|does_not_exist|ECONNREFUSED|postgres/i);
    } finally { bad.stop(); }
  });

  test('read-only API rejects methods other than GET and HEAD', { todo: 'handlers ignore req.method: answer 405 with an Allow header' }, async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const r = await fetch(`${s.url}/api/match?game=${LIVE_GAME}`, { method });
      assert.equal(r.status, 405, method);
    }
  });
});
