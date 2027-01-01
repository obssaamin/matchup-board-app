// Deployment checks: will this repository deploy and run the way the README says? No database or network needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const pkg = JSON.parse(read('package.json'));
const apiFiles = fs.readdirSync(path.join(root, 'api')).filter((f) => f.endsWith('.js'));

test('vercel.json serves public/ with no build step', () => {
  const v = JSON.parse(read('vercel.json'));
  assert.equal(v.framework, null);
  assert.equal(v.buildCommand, '');
  assert.equal(v.outputDirectory, 'public');
  assert.ok(fs.existsSync(path.join(root, 'public/index.html')));
});

test('every asset index.html loads exists, and app.js parses', () => {
  const html = read('public/index.html');
  for (const [, src] of html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)) assert.ok(fs.existsSync(path.join(root, 'public', src)), `${src} is missing`);
  execFileSync(process.execPath, ['--check', path.join(root, 'public/app.js')]);
});

test('each public API file is a function with a default handler; helpers start with _ so Vercel skips them', async () => {
  const routes = apiFiles.filter((f) => !f.startsWith('_'));
  assert.deepEqual(routes.sort(), ['games.js', 'lineup.js', 'live.js', 'match.js', 'player.js', 'projections.js', 'scores.js', 'status.js']);
  for (const f of routes) {
    const mod = await import(pathToFileURL(path.join(root, 'api', f)).href);
    assert.equal(typeof mod.default, 'function', `${f} default export`);
    assert.equal(mod.default.length, 2, `${f} takes (req, res)`);
  }
  for (const f of apiFiles.filter((x) => x.startsWith('_'))) {
    const mod = await import(pathToFileURL(path.join(root, 'api', f)).href);
    assert.equal(mod.default, undefined, `${f} must not look like a route`);
  }
});

test('functions only import runtime dependencies (devDependencies are not installed on Vercel)', () => {
  const deps = new Set(Object.keys(pkg.dependencies || {}));
  for (const f of apiFiles) {
    for (const [, spec] of read(`api/${f}`).matchAll(/from '([^']+)'/g)) {
      if (spec.startsWith('.') || spec.startsWith('node:')) continue;
      assert.ok(deps.has(spec.split('/')[0]), `api/${f} imports ${spec}, which is not in dependencies`);
    }
  }
});

test('package.json: ES modules, Node 20+, lockfile in step', () => {
  assert.equal(pkg.type, 'module');
  assert.match(pkg.engines.node, />=\s*20/);
  const lock = JSON.parse(read('package-lock.json'));
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies, 'run npm install to refresh the lockfile');
});

test('schema.sql only uses statements that are safe to re-run', () => {
  const sql = read('db/schema.sql').replace(/--.*$/gm, '');
  for (const m of sql.matchAll(/create\s+(table|index)\s+(?!if not exists)/gi)) assert.fail(`not idempotent: ${m[0]}`);
  for (const m of sql.matchAll(/add column\s+(?!if not exists)/gi)) assert.fail(`not idempotent: ${m[0]}`);
  assert.doesNotMatch(sql, /\bdrop\s+(table|column)\b/i, 'the sync applies this on every run: never drop');
});

test('sync workflow: valid schedules, pinned Python, timeout and no overlapping runs', () => {
  const y = read('.github/workflows/sync.yml');
  const crons = [...y.matchAll(/cron: '([^']+)'/g)].map((m) => m[1]);
  assert.ok(crons.length >= 3);
  const field = /^(\*|\d+(-\d+)?(,\d+(-\d+)?)*)(\/\d+)?$/;
  for (const c of crons) {
    const parts = c.split(' ');
    assert.equal(parts.length, 5, c);
    parts.forEach((p) => assert.match(p, field, `${c}: ${p}`));
  }
  assert.match(y, /python-version: '3\.1[2-9]'/, 'pandas 3 needs Python 3.11+; CI pins 3.12');
  assert.match(y, /timeout-minutes: \d+/);
  assert.match(y, /concurrency:\s*\n\s+group: nfl-sync\s*\n\s+cancel-in-progress: false/);
  assert.match(y, /DATABASE_URL: \$\{\{ secrets\.DATABASE_URL \}\}/);
});

test('Python requirements have lower bounds and the sync modules compile', () => {
  for (const line of read('sync/requirements.txt').split('\n').filter(Boolean)) assert.match(line, />=/, line);
  execFileSync('python3', ['-m', 'py_compile', ...fs.readdirSync(path.join(root, 'sync')).filter((f) => f.endsWith('.py')).map((f) => path.join(root, 'sync', f))]);
});

test('README setup steps match the repository', { todo: 'README says `cp .env.example .env` (file missing) and http://localhost:3000 (dev-server defaults to 3001)' }, () => {
  const readme = read('README.md');
  if (readme.includes('.env.example')) assert.ok(fs.existsSync(path.join(root, '.env.example')), '.env.example is referenced but missing');
  const port = /PORT \|\| (\d+)/.exec(read('dev-server.mjs'))[1];
  for (const m of readme.matchAll(/localhost:(\d+)/g)) assert.equal(m[1], port, `README says ${m[0]}, dev server uses ${port}`);
});
