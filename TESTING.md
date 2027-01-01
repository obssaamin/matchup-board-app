# Testing

Six layers, each with its own command. `npm test` is fast and needs nothing but `npm install`. The rest need a
throwaway Postgres in `DATABASE_URL_TEST`. **The tests wipe that database** (`drop schema public cascade`), so never
point it at Neon.

| Command | Layer | Needs | What it covers |
|---|---|---|---|
| `npm test` (= `test:unit`) | JS unit, static security, deploy config | nothing | ESPN parser, `_db.js` helpers, every API handler with a scripted DB and fake ESPN, secrets scan, CI permissions, Vercel and workflow config |
| `npm run test:py` | Python unit (+ DB) | Python deps, `pytest` | projections, ratings, lineups, availability, K/DST, tendency, usage, sync row builders, `.env` loading; `-m db` adds upsert and constraint tests |
| `npm run test:db` | integration, API contract, security, smoke script | Postgres | real SQL against the schema and seeded data, response shapes and headers, injection fuzzing, path traversal, the post-deploy script |
| `npm run test:e2e` | end-to-end | Postgres, a browser | the app in Chromium on a Pixel 7 viewport (and desktop for smoke): home, game tabs, live, players hub, settings, error states, XSS |
| `npm run smoke -- <url>` | deployment | a deployed URL | read-only checks that a deployment is up, its data is fresh and the API answers |
| `npm run test:all` | all of the above except smoke | | |

## Running it locally

```bash
pip install -r sync/requirements.txt pytest
npm install
npx playwright install chromium            # once; or PW_CHANNEL=chrome to use an installed Google Chrome

docker run -d --name mb-test -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=matchup_test -p 5433:5432 postgres:16
export DATABASE_URL_TEST=postgresql://postgres:postgres@localhost:5433/matchup_test

npm run test:all
```

Without `DATABASE_URL_TEST` the database suites are skipped, not failed.

## How the stack tests work

`tests/helpers/seed.mjs` builds one small world that every database suite shares. Times are relative to `now()`, so
"live" and "upcoming" stay true whenever the tests run.

- Week 14: NE @ BUF, final 20 to 27, with actual PPR
- Week 15: CHI @ BUF kicked off an hour ago (live, ESPN event 401); NE @ MIA in two days
- CHI's WR2 is Out (never projected), BUF's TE is Questionable
- One NE receiver is named `Evil <img src=x onerror=...> Receiver`, so the XSS tests have something to render
- Sleeper ids for 21 players (`SLEEPER_PLAYERS`); `tests/helpers/sleeper-mock.mjs` serves user `testcoach` and a
  half-PPR league (9001) whose team plays "Rival" in week 15

`tests/helpers/server.mjs` starts the real `dev-server.mjs` in a child process, with `fetch` replaced for ESPN's and
Sleeper's hosts only (`tests/helpers/espn-mock.mjs`, `tests/helpers/sleeper-mock.mjs`). Nothing in the tests reaches
ESPN, Sleeper or nflverse. To check the live parser against
the real feed on game day, `npm run check:live` is still the tool.

## CI

`.github/workflows/test.yml` runs on every push to `main` and every pull request, in four parallel jobs:

- `unit`: JS and Python unit tests
- `integration`: Postgres 16 as a service container
- `e2e`: Playwright; uploads the HTML report when a test fails
- `audit`: `npm audit` on runtime dependencies, and `pip-audit` on the sync requirements

`.github/workflows/deploy-check.yml` runs after each successful Vercel deployment, from GitHub's `deployment_status`
event, or by hand with a URL. It runs the smoke script and the browser smoke test against that deployment. If Vercel
Deployment Protection is on for previews, those runs get a 401. Either add a bypass token or run the check on
production only.

## Known gaps (tests marked `todo` / `fixme`)

These tests run on every build and report their result, but they do not fail the build. Each one describes a real
issue found while writing the suite. Once the fix lands, remove the `todo` (or change `test.fixme` to `test`), and
the test then guards the fix.

| Test | Issue | Fix |
|---|---|---|
| security/api: server errors do not reveal database details | every handler sends `e.message` on a 500, e.g. `database "x" does not exist` | send a generic message; keep `console.error` for the log |
| security/api: a NUL byte in a text parameter is a 400 | `?game=%00` makes Postgres throw, so the request is a 500 (uncached) | validate ids before querying, e.g. `/^[\w:-]{1,40}$/` |
| security/api: read-only API rejects other methods | `POST`/`DELETE` are answered like `GET` | answer 405 with `Allow: GET, HEAD` |
| security/config: deployed responses carry security headers | `vercel.json` sets no headers | add `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `frame-ancestors` |
| deploy/config: README setup steps match the repository | README says `cp .env.example .env` (file missing) and port 3000 (dev server uses 3001) | add `.env.example`; fix the port |

Also noted, not tested: `projections.week_state` divides by zero if the history has no plays at all. Real nflverse
data always has plays, so this only matters if the function is reused on hand-made data.

## Adding tests

- **A new API field**: add it to the shape in `tests/api/contract.test.mjs`. If it comes from new SQL, add a case to
  `tests/integration/stack.test.mjs`.
- **A new handler query**: the unit tests' fake DB fails on any SQL it has no route for. Add a route in
  `tests/unit/handlers.test.mjs`.
- **A model change in `sync/`**: the invariant tests in `sync/tests/test_projections.py` should keep passing: range
  order, no future data, Out players dropped, volume handed to teammates. Pin new behaviour with a small synthetic
  frame from `conftest.py`.
- **A new screen**: add a spec in `tests/e2e/`. If it shows player names, add a check to `security.spec.mjs`.
