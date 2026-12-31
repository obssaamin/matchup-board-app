// Sleeper's public, read-only API (https://docs.sleeper.com). No key. Free for non-commercial use.
// Sleeper answers 200 with a null body for an unknown user or league; that comes back here as null.
const BASE = 'https://api.sleeper.app/v1';

export class SleeperError extends Error {}

export async function sleeperJson(path, { timeoutMs = 8000, fetchImpl = globalThis.fetch } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(BASE + path, { signal: ctrl.signal, headers: { accept: 'application/json' } });
    if (r.status === 404) return null;
    if (!r.ok) throw new SleeperError(`Sleeper responded ${r.status}`);
    return await r.json();
  } catch (e) {
    throw e instanceof SleeperError ? e : new SleeperError(`Sleeper is unreachable (${e.name === 'AbortError' ? 'timeout' : e.message})`);
  } finally {
    clearTimeout(timer);
  }
}
