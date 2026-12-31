// Test doubles for the API handlers: a scripted database, a fake ESPN, and req/res objects.
//
// The handlers build their own pg.Pool through api/_db.js, so the fake database replaces pg.Pool.prototype.query.
// Each route is [regex matched against the SQL, rows or (sql, params) => rows]. Unmatched SQL fails the test loudly,
// so a new query in a handler cannot silently return nothing.
import pg from 'pg';

process.env.DATABASE_URL ||= 'postgresql://unit-test@127.0.0.1:1/never-connected';

export const calls = [];
let routes = [];
const realQuery = pg.Pool.prototype.query;

export function fakeDb(r) {
  routes = r;
  calls.length = 0;
  pg.Pool.prototype.query = async function (sql, params = []) {
    calls.push({ sql, params });
    for (const [re, out] of routes) {
      if (re.test(sql)) {
        if (out instanceof Error) throw out;
        return { rows: typeof out === 'function' ? out(sql, params) : out };
      }
    }
    throw new Error(`fakeDb: no route for query:\n${sql}`);
  };
}
export function restoreDb() { pg.Pool.prototype.query = realQuery; }

// ---- ESPN ---------------------------------------------------------------------------------------
const realFetch = globalThis.fetch;
export const fetched = [];
export function fakeEspn(handler) {
  fetched.length = 0;
  globalThis.fetch = async (url, opts) => {
    fetched.push(String(url));
    const out = await handler(String(url), opts);
    if (out instanceof Error) throw out;
    if (typeof out === 'number') return { ok: false, status: out, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => out };
  };
}
export function restoreFetch() { globalThis.fetch = realFetch; }

// ---- http ---------------------------------------------------------------------------------------
export function req(url) { return { url, method: 'GET', headers: {} }; }

export async function call(handler, url) {
  const headers = {};
  let body = '';
  const res = {
    statusCode: 200,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(b) { body = b ?? ''; },
  };
  await handler(req(url), res);
  let json = null;
  try { json = JSON.parse(body); } catch { /* not json */ }
  return { status: res.statusCode, headers, body, json };
}

export const quiet = (t) => { const e = console.error; console.error = () => {}; t.after(() => { console.error = e; }); };
