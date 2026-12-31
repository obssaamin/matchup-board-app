// Tests the post-deploy smoke script itself: it passes against a healthy stack and fails loudly otherwise.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { useStack, skip } from '../helpers/stack.mjs';
import { freePort } from '../helpers/server.mjs';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/smoke.mjs');
const run = (url, env = {}) => spawnSync(process.execPath, [script, url], { encoding: 'utf8', env: { ...process.env, ...env } });

test('smoke script needs a URL', () => {
  assert.equal(run('').status, 2);
});

test('smoke script fails when nothing is listening', async () => {
  const r = run(`http://127.0.0.1:${await freePort()}`);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL\s+app shell/);
});

describe('smoke script against the local stack', { skip }, () => {
  const s = useStack();

  test('passes on a healthy deployment', () => {
    const r = run(s.url);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /All checks passed/);
  });

  test('fails when the data is stale', async () => {
    const r = run(s.url, { MAX_SYNC_AGE_HOURS: '1' });          // seeded sync is 2 h old
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL\s+data freshness.*limit 1 h/);
  });

  test('fails when the database has never synced', async () => {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await c.connect();
    await c.query('delete from sync_runs');
    await c.end();
    const r = run(s.url);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /no successful sync yet/);
  });
});
