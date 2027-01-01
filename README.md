# Matchup Board

Mobile-first NFL matchup and fantasy hub. Pick a week, open a game, and see:

- **Matchup**: both starting lineups on a field view with a 0.0 to 10.0 matchup rating for every starter (10 is the easiest matchup).
- **Projections**: pre-game PPR projections for every QB, RB, WR and TE, built from past games, each player's usage and
  efficiency, the betting line and the matchup rating. Tap a player to see what moved the number.
- **Live**: live fantasy points (full PPR) for every player in a game, with a projected final while it is being played.
- **Stats** and **Analysis**: last five games per starter and a short read on the key matchups.

The **Players** tab in the bottom bar ranks the week's best plays across all games. The **Lineup** tab connects a
Sleeper league (username, then league, then team; read only) and shows your starters and bench with these projections
in your league's scoring, live points from Sleeper, your matchup and win chance, and what to change before kickoff.
Sleeper's API is free for non-commercial use; commercial use needs a license from Sleeper.

```
nflverse  ──(GitHub Action, Python)──▶  Neon Postgres  ◀──(Vercel functions)──  phone browser
 free data     nightly, game days,        ratings and projections   /api/games  /api/match
 (stats, lines, injuries)  and Wed to Sat computed during the sync  /api/projections
                                                                    /api/live  /api/scores ──▶ ESPN (live only)
```

| Folder | What it is |
|---|---|
| `db/schema.sql` | Tables. The sync applies it on every run, so there is nothing to migrate by hand. |
| `sync/` | Python job: downloads nflverse data, picks lineups, computes ratings and projections, upserts into Postgres. `backtest.py` checks the projections against real results. |
| `.github/workflows/sync.yml` | Runs the sync nightly and several times on Sundays. |
| `api/` | Read-only endpoints: `games`, `match`, `projections`, `status`, plus `live` and `scores`, which read ESPN's live feed (`_espn.js` holds the parser). |
| `tests/`, `sync/tests/` | Unit, integration, API, end-to-end, security and deployment tests. See [TESTING.md](TESTING.md). |
| `public/` | The app (plain HTML, CSS and JS, no build step). |
| `dev-server.mjs` | Local server that serves `public/` and runs `api/` without the Vercel CLI. |

## Set up (about 15 minutes)

### 1. Neon
1. Create a project at neon.com (free plan).
2. Click **Connect** and copy the connection string. There are two variants: the **pooled** one (host contains
   `-pooler`) for the app, and the direct one. Either works for the sync. Both end in `?sslmode=require`.

### 2. GitHub
1. Push this folder to a new GitHub repository.
2. **Settings, Secrets and variables, Actions, New repository secret**: name `DATABASE_URL`, value is your Neon string.
3. **Actions, Sync NFL data, Run workflow** to load the data now. The first run creates the tables and takes about a minute.
   If it is green, open the Neon SQL editor and run `select count(*) from games;`. A full season is 272 games.

### 3. Deploy the app (Vercel)
1. Import the repository in Vercel. Framework preset: **Other**. No build command.
2. Add the environment variable `DATABASE_URL` using the **pooled** Neon string.
3. Deploy, then open the URL on your phone. Tip: in **Settings, Functions**, set the region closest to your Neon region.

### Run it locally
```bash
cp .env.example .env          # paste your DATABASE_URL
npm install
pip install -r sync/requirements.txt
npm run sync                  # loads the current season
npm run dev                   # http://localhost:3000
npm test                      # fast unit tests (see TESTING.md for the full suite)
npm run backtest -- --season 2026    # how accurate are the projections? (needs the sync to have run)
npm run check:live            # confirms the live feed still parses, against a real game (run this on game day)
```

## When the sync runs

All times are UTC, and GitHub starts scheduled runs on a best-effort basis, so expect a few minutes of drift.

| Cron | UTC | Central (winter) | Why |
|---|---|---|---|
| `0 9 * * *` | every day 09:00 | 3:00 AM | nflverse publishes the previous day's stats overnight |
| `30 16,22 * * 0` | Sunday 16:30 and 22:30 | 10:30 AM and 4:30 PM | inactives before the 1 PM ET games, then after the early window |
| `30 1,5 * * 1` | Monday 01:30 and 05:30 | Sunday 7:30 PM and 11:30 PM | after the late games, then after the Sunday night game |

Central time is one hour later during daylight saving time. To change the schedule, edit `.github/workflows/sync.yml`.
GitHub disables scheduled workflows in public repositories after 60 days without repository activity, so make a
commit now and then, or keep the repository private.

The sync is idempotent. Everything is an upsert, and lineups and ratings for games that are already final are
frozen (add `--force`, or tick the box when running the workflow by hand, to recompute them).

## Projections

See `sync/projections.py`, which is documented at the top of the file. For each game, a team's expected dropbacks and
rushes come from its recent pace and pass rate, then the **betting line** moves the pass and run split (favorites run more,
high totals pass more) and scales touchdowns by the team's implied points. Each player's recent **share** of targets,
carries and attempts is multiplied by his **efficiency** (yards per target, catch rate, yards per carry, touchdown rates,
pulled toward the league average when the sample is small). The **matchup rating** then nudges yardage and touchdown
rates by up to about 6 percent. Players ruled out are dropped and their share goes to teammates. Before Friday's official
  designations, a player who has missed two or more games stays out unless the
  practice report says otherwise, and one who missed only the last game is listed as questionable (`sync/availability.py`). A player who has missed two or
  more games and is no longer a depth chart starter is not projected unless he practices fully. In upcoming games the
  next man on the depth chart replaces a ruled-out starter on the Matchup tab. Questionable (93 percent)
and doubtful (25 percent) are weighted. A small **boom/bust** shift is then added for players who have lately beaten or
missed their projection (last 8 games, about 11 percent of the average miss, usually under a point; see `sync/tendency.py`). Each projection has a floor and ceiling (about the 20th and 80th percentile) and a
confidence label.

Past games keep the projection they had before kickoff, so you can compare a projection with the result.

### How accurate is it?

`npm run backtest` projects every game using only earlier data and compares it with real PPR points (2026, weeks 4 to 16,
players projected at 4 or more points):

| | Mean absolute error | Correlation |
|---|---|---|
| Player's season average (the usual shortcut) | 6.15 | 0.47 |
| This model without betting line or matchup | 5.84 | 0.48 |
| + betting line | 5.79 | 0.49 |
| + matchup rating | 5.79 | 0.49 |

- The model beats a season average in both 2025 and 2026. The betting line helps most for quarterbacks (correlation 0.30 to 0.40).
- **The 0 to 10 matchup rating adds very little once the betting line is in.** Measured effect is about +3 percent (2026) to +6 percent (2025) of
  points per rating point, with a margin of error about as large as the effect. The line already prices how good a defense is. The
  rating is still useful for reading a game, but do not expect it to move projections much. The size of its effect is the
  `MATCHUP_K` constant, and the backtest prints what the data supports.
- Fantasy scoring is noisy. A 0.49 correlation is typical, and no projection can predict touchdowns well.
- The constants were tuned mostly on 2025 and partly on 2026, so the 2026 numbers are not fully out of sample.
- Not modeled: weather beyond what is in the schedule feed, coverage matchups (a shadow corner on a receiver), and
  game-time inactives that are not on the injury report yet. Re-run the sync after inactives post.
- Betting lines come from nflverse's schedule feed. How often it updates its lines is not documented, so check
  `spread_line` in the `games` table close to kickoff before trusting a late move.

## RB and WR usage signals

See `sync/usage.py`. A correction of at most 3 points (typically about 0.5) from snap share and, for RBs, the trend in snaps
and touches; for WRs, expected fantasy points from recent opportunity and air-yards share. The gain is small: on 2026
mean absolute error moved 5.45 to 5.45 for RBs and 5.38 to 5.35 for WRs, and the features were chosen with 2026 in view,
so even that is likely optimistic. `python sync/usage.py` re-fits and prints the weights.

## Kickers and D/ST

See `sync/kdst.py`. Two small linear models fitted on 2023-2025: kickers mostly follow their team's implied points, D/ST
the opponent's implied points plus recent sacks and giveaways. Scoring is the common ESPN default, listed in that file.
On 2026 (held out): D/ST mean absolute error 3.78 against 4.10 for a season average; kickers 3.67 against 3.82. Kickers
are close to unpredictable. `python sync/kdst.py` re-fits and prints the constants.

## Live fantasy stats

`/api/live` reads ESPN's public game feed and scores every player in full PPR (1 per catch, 0.1 per rush or receiving
yard, 0.04 per passing yard, 6 per rushing or receiving touchdown, 4 per passing touchdown, minus 2 per interception or
lost fumble). It adds the pre-game projection and **on pace for**, which is points so far plus the projection for the share
of the game left. The tab refreshes every 15 seconds during a game. Finished games fall back to nflverse's own stats if
ESPN is unreachable.

Things to know:
- ESPN's feed is **unofficial**. It has no guarantees and its format can change. All parsing is in `api/_espn.js`, and
  `npm run check:live` prints what ESPN sends and what was parsed, so a format change is obvious.
- The parser was tested against a fixture shaped like ESPN's documented payload, but it **has not been run against a real
  game** (the build environment could not reach ESPN). Run `npm run check:live` once on game day and compare a few lines with
  espn.com.
- Live totals leave out two-point conversions. The official nflverse number, which includes them, replaces the live one overnight.
- ESPN's terms limit commercial use of its data. Check them if you plan to publish the app widely.

## How the data is used

| nflverse feed | Used for |
|---|---|
| schedules | games, kickoff times, scores |
| depth charts | the 11 starters per side, taken from the snapshot closest before kickoff (3-4 and 4-3 fronts are handled) |
| player stats and team stats | the Stats tab and every rating |
| snap counts | snap share (shown for offensive linemen and cornerbacks) |
| rosters | names and the id mapping between feeds |
| injuries | the dot on a player, the report in the player sheet, and who is dropped from projections |
| schedules (betting lines) | spread, total and moneylines on each game, roof, temperature and wind |

One season is about 21 MB in Postgres, so the free storage allowance is not a concern.

## How a rating is calculated

See `sync/ratings.py`. Every rating is a blend of two percentiles against the rest of the league, using only games
played **before** that week, so a past game shows its pre-game rating.

- **Unit part.** How tough the opposing unit has been for that kind of player this season. For a wide receiver that is
  the defense's EPA allowed per target to wide receivers. For a quarterback it is passing EPA allowed plus pass rush.
  For a defensive lineman it is how well the offense has protected and run.
- **Head-to-head part.** How tough the specific players he lines up against are (WR1 against the left corner, left tackle
  against the right end, and so on, using the `faces` column), based on their production this season.
- Rating = `10 * (0.6 * unit + 0.4 * head-to-head)`, pulled toward 5.0 over the first four games of the season.
  Defensive linemen use the unit part only, because nflverse has no individual blocking stats.

This is a first version meant to be tuned. The weights and metrics are at the top of `ratings.py`.
Change them and run the sync with `--force`.

## Not included

- Licensed player photos. Avatars link to the NFL-owned headshots listed in nflverse's rosters (initials when there is none),
  for personal test use only. Remove them or switch to a licensed source before sharing the app or making money from it.
- Settings. The page is a placeholder.
- Individual defensive players in fantasy projections, live scoring for kickers and D/ST, and league-specific scoring.
- Notifications. Live data only updates while the app is open.

## Credits

Data from [nflverse](https://nflverse.com) via `nflreadpy`, licensed CC-BY 4.0. Keep the attribution in Settings.
Live game stats from ESPN's unofficial public feed.
