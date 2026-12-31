// Starts the real dev server (dev-server.mjs) against the test database, with ESPN mocked, in a child process.
//
//   node tests/helpers/server.mjs            # used by Playwright's webServer; seeds the DB first when SEED=1
//   import { startServer } from './server.mjs'   # used by node:test suites; returns { url, stop }
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }).on('error', reject);
  });
}

export async function startServer({ env = {} } = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
    cwd: root, env: { ...process.env, ...env, PORT: String(port), DATABASE_URL: process.env.DATABASE_URL_TEST, SEED: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`server exited early:\n${log}`);
    try { await fetch(url + '/styles.css'); return { url, stop: () => child.kill(), log: () => log }; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  child.kill();
  throw new Error(`server did not start:\n${log}`);
}

// ---- run as a script: mock ESPN, optionally seed, then load the real dev server ----------------
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
  const { installEspnMock } = await import('./espn-mock.mjs');
  installEspnMock();
  const { installSleeperMock } = await import('./sleeper-mock.mjs');
  installSleeperMock();
  if (process.env.SEED === '1') {
    const { resetAndSeed } = await import('./seed.mjs');
    await resetAndSeed(process.env.DATABASE_URL);
  }
  await import(pathToFileURL(path.join(root, 'dev-server.mjs')).href);
}
