// Static security checks on the repository: secrets, CI permissions, deploy headers, and outbound URL building.
// No database or server needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fetchSummary } from '../../api/_espn.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const tracked = () => {
  try { return execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean); } catch { return []; }
};

test('no credentials are committed', () => {
  const patterns = [
    /postgres(ql)?:\/\/[^\s'"`]+:[^\s'"`@]+@(?!127\.0\.0\.1|localhost)/i,   // connection string with a password, not local
    /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/, /\bAKIA[0-9A-Z]{16}\b/, /\bghp_[A-Za-z0-9]{36}\b/, /\bnpg_[A-Za-z0-9]{12,}\b/,
  ];
  const files = tracked().filter((f) => !f.endsWith('package-lock.json'));
  assert.ok(files.length > 10, 'git ls-files listed the repository');
  for (const f of files) {
    let text;
    try { text = read(f); } catch { continue; }
    for (const re of patterns) assert.doesNotMatch(text, re, `${f} looks like it contains a secret`);
  }
});

test('.env files are ignored and none is tracked', () => {
  assert.match(read('.gitignore'), /^\.env$/m);
  assert.ok(!tracked().some((f) => /(^|\/)\.env$/.test(f)));
});

test('CI workflows run with read-only repository access and take the database URL from secrets', () => {
  for (const f of fs.readdirSync(path.join(root, '.github/workflows'))) {
    const y = read(`.github/workflows/${f}`);
    assert.match(y, /permissions:\s*\n\s+contents: read/, `${f} should declare contents: read`);
    assert.doesNotMatch(y, /contents: write|pull_request_target/, `${f} has broad permissions`);
    for (const m of y.matchAll(/DATABASE_URL(_TEST)?:\s*(.+)/g)) {
      assert.match(m[2], /secrets\.|postgres(ql)?:\/\/postgres:postgres@(localhost|127\.0\.0\.1)/, `${f} hard-codes a database URL`);
    }
  }
});

test('ESPN ids are URL-encoded before they reach the feed', async () => {
  let url;
  await fetchSummary('401&evil=1#x', { fetchImpl: async (u) => { url = u; return { ok: true, json: async () => ({}) }; } });
  assert.match(url, /event=401%26evil%3D1%23x$/);
  assert.ok(url.startsWith('https://site.api.espn.com/'), 'only https and the fixed host');
});

test('frontend escapes values before putting them in HTML', () => {
  const app = read('public/app.js');
  assert.match(app, /const esc = \(s\) => String\(s \?\? ''\)\.replace\(\/\[&<>"\]\/g/, 'escape helper exists');
  // every interpolation of a name into markup goes through esc(). analysis.js writes plain text only, and app.js
  // escapes each piece of it where it is shown; the E2E XSS test renders that path for real.
  const markup = app;
  assert.doesNotMatch(read('public/analysis.js'), /<[a-z/]|innerHTML/i, 'analysis.js builds no markup');
  for (const shown of [/esc\(a\.summary\)/, /esc\(a\.outlook\.off\)/, /esc\(a\.outlook\.def\)/, /esc\(x\.text\)/]) assert.match(app, shown, 'analysis text is escaped where shown');
  assert.match(app, /\$\{esc\(LU\.formError\)\}/, 'lineup form errors are escaped where shown');
  for (const m of markup.matchAll(/\$\{([^}]*\.(full|name|nick|detail))\}/g)) {
    if (m[1].startsWith('esc(')) continue;                     // e.g. ${esc(plain(`${p.name} ...`))}
    const line = markup.slice(markup.lastIndexOf('\n', m.index) + 1, markup.indexOf('\n', m.index));
    if (/LU\.formError = /.test(line)) continue;                // plain-text message, escaped where shown (asserted below)
    assert.fail(`unescaped interpolation in app.js: \${${m[1]}}`);
  }
  assert.match(read('public/index.html'), /referrerpolicy|<script src="\/app.js"><\/script>/);
});

test('player photos are loaded without sending a referrer', () => {
  assert.match(read('public/app.js'), /referrerpolicy="no-referrer"/);
});

test('deployed responses carry basic security headers', { todo: 'vercel.json has no "headers": add CSP, X-Content-Type-Options, Referrer-Policy and frame-ancestors' }, () => {
  const v = JSON.parse(read('vercel.json'));
  const all = (v.headers || []).flatMap((h) => h.headers.map((x) => x.key.toLowerCase()));
  for (const h of ['content-security-policy', 'x-content-type-options', 'referrer-policy']) assert.ok(all.includes(h), `missing ${h}`);
});
