#!/usr/bin/env python3
"""Check the projection model against what actually happened.

    DATABASE_URL=postgresql://... python sync/backtest.py --season 2026 --from-week 4
    python sync/backtest.py --calibrate          # re-fit the betting-market constants (no database needed)

For every completed week, each game is projected using only data from earlier weeks (plus that week's injury
report and betting lines), then compared with the real PPR points. Four versions are compared:

  season average   the player's average PPR over games played this season (what most people do by hand)
  neutral          usage x efficiency model, ignoring the betting market and the matchup rating
  + market         adds the spread and total
  + matchup        adds the 0 to 10 matchup rating (needs DATABASE_URL, the ratings come from the sync)
  + tendency       adds boom/bust history
  + usage          adds the RB and WR usage signals; this is what the app shows

Players who were projected but did not play count as zero, because a real lineup decision has the same risk.
"""
from __future__ import annotations

import argparse
import os
import sys

import numpy as np
import pandas as pd

import nflreadpy as nfl

from env import load_env
from projections import Context, ppr_points, project_week, week_state  # noqa: F401  (ppr_points re-exported for notebooks)
from tendency import Tendency
from usage import Usage


def corr(a, b) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.corrcoef(a, b)[0, 1]) if len(a) > 2 and a.std() > 0 and b.std() > 0 else float('nan')


def fetch_ratings(season: int) -> dict:
    """(game_id, player_id) -> rating and (game_id, team, grp) -> unit average, from the synced database."""
    url = os.environ.get('DATABASE_URL')
    if not url:
        return {}
    import psycopg2
    conn = psycopg2.connect(url)
    cur = conn.cursor()
    cur.execute("""select r.game_id, r.player_id, r.rating::float, l.team, l.grp
                     from ratings r join lineups l on l.game_id = r.game_id and l.team = r.team and l.side = r.side and l.player_id = r.player_id
                    where r.side = 'off' and r.game_id like %s""", (f'{season}\\_%',))
    rows = cur.fetchall()
    conn.close()
    out, acc = {}, {}
    for gid, pid, rating, team, grp in rows:
        out[(gid, pid)] = rating
        acc.setdefault((gid, team, grp), []).append(rating)
    out.update({k: float(np.mean(v)) for k, v in acc.items()})
    return out


def run(season: int, from_week: int) -> None:
    print(f'Loading {season - 1}-{season} data')
    ps = nfl.load_player_stats(seasons=[season - 1, season]).to_pandas()
    sched = nfl.load_schedules(seasons=[season - 1, season]).to_pandas()
    inj = nfl.load_injuries(seasons=season).to_pandas()
    ctx = Context(ps, sched)
    ratings = fetch_ratings(season)
    print(f'Ratings available: {"yes" if ratings else "no (matchup version skipped)"}')

    cur_games = sched[(sched['season'] == season) & (sched['game_type'] == 'REG') & sched['home_score'].notna()]
    last_week = int(cur_games['week'].max())
    actual = ctx.h[ctx.h['season'] == season].set_index(['week', 'player_id'])['fantasy_points_ppr']
    hist = ctx.h

    tendency = Tendency(ctx, sched, inj)
    years = [season - 1, season]
    usage = Usage(ps, nfl.load_snap_counts(seasons=years).to_pandas(), nfl.load_ff_opportunity(seasons=years).to_pandas(),
                  nfl.load_rosters(seasons=years).to_pandas())
    recs = []
    for wk in range(from_week, last_week + 1):
        games = cur_games[cur_games['week'] == wk]
        if games.empty:
            continue
        i = inj[(inj['week'] == wk) & inj['report_status'].notna() & inj['gsis_id'].notna()]
        injuries = dict(zip(i['gsis_id'], i['report_status']))
        st = week_state(ctx, season, wk)
        runs = {
            'neutral': project_week(ctx, season, wk, games, injuries, ratings, market=False, matchup=False, state=st),
            'market': project_week(ctx, season, wk, games, injuries, ratings, market=True, matchup=False, state=st),
            'matchup': project_week(ctx, season, wk, games, injuries, ratings, market=True, matchup=True, state=st) if ratings else [],
            'tendency': project_week(ctx, season, wk, games, injuries, ratings, state=st, tendency=tendency.before(season, wk)),
        }
        runs['usage'] = project_week(ctx, season, wk, games, injuries, ratings, state=st, tendency=tendency.before(season, wk))
        usage.apply(runs['usage'], season, wk)
        full = {r['player_id']: r for r in runs['usage']}
        by = {k: {r['player_id']: r for r in v} for k, v in runs.items()}
        past = hist[(hist['tix'] < season * 100 + wk) & (hist['season'] == season)]
        avg = past.groupby('player_id')['fantasy_points_ppr'].mean()
        for pid, r in full.items():
            row = {'week': wk, 'player_id': pid, 'name': r['name'], 'grp': r['grp'], 'team': r['team'],
                   'actual': float(actual.get((wk, pid), 0.0)), 'season_avg': float(avg.get(pid, np.nan)),
                   'floor': r['floor_ppr'], 'ceil': r['ceil_ppr'], 'rating': r['drivers']['rating'], 'conf': r['confidence']}
            for k in ('neutral', 'market', 'matchup', 'tendency', 'usage'):
                row[k] = by[k][pid]['proj_ppr'] if pid in by[k] else np.nan
            recs.append(row)
    df = pd.DataFrame(recs)
    if df.empty:
        print('No projections to evaluate')
        return
    top = 'usage'
    df = df[df[top] >= 4.0].copy()
    print(f'\nWeeks {from_week}-{last_week}: {len(df):,} player-games projected at 4.0+ PPR\n')

    models = [('season avg', 'season_avg'), ('neutral', 'neutral'), ('+ market', 'market')] + ([('+ matchup', 'matchup')] if ratings else []) + [('+ tendency', 'tendency'), ('+ usage', 'usage')]
    ev = df.dropna(subset=['season_avg'] + [m for _, m in models])
    print(f'Comparison on {len(ev):,} player-games that every version projected')
    lines = []
    for grp in ('ALL', 'QB', 'RB', 'WR', 'TE'):
        d = ev if grp == 'ALL' else ev[ev['grp'] == grp]
        for label, col in models:
            e = d[col] - d['actual']
            wk_r = [corr(g[col], g['actual']) for _, g in d.groupby('week') if len(g) > 8]
            lines.append((grp, label, len(d), e.abs().mean(), np.sqrt((e ** 2).mean()), e.mean(), corr(d[col], d['actual']), np.nanmean(wk_r)))
    out = pd.DataFrame(lines, columns=['group', 'model', 'n', 'MAE', 'RMSE', 'bias', 'corr', 'weekly corr'])
    print(out.round(3).to_string(index=False))

    print('\nCalibration: average projection against average result, by projection size')
    df['bucket'] = pd.cut(df[top], [4, 6, 8, 10, 13, 17, 22, 100])
    cal = df.groupby('bucket', observed=True).agg(n=('actual', 'size'), projected=(top, 'mean'), actual=('actual', 'mean'))
    cal['gap'] = cal['projected'] - cal['actual']
    print(cal.round(2).to_string())

    inside = ((df['actual'] >= df['floor']) & (df['actual'] <= df['ceil'])).mean()
    below = (df['actual'] < df['floor']).mean()
    above = (df['actual'] > df['ceil']).mean()
    print(f'\nFloor to ceiling band: {inside:.0%} of results inside (aim: about 60%), {below:.0%} below the floor, {above:.0%} above the ceiling')
    for conf, d in df.groupby('conf'):
        print(f'  confidence {conf:<7} n={len(d):<5} MAE {np.abs(d[top] - d["actual"]).mean():.2f}')

    if ratings:
        print('\nMatchup effect check (does an easier matchup mean more points than the market-only projection?)')
        d = df.dropna(subset=['rating', 'market']).copy()
        d['s'] = (d['rating'] - 5) / 5          # 10 = easiest
        d['miss'] = (d['actual'] - d['market']) / d['market']
        for grp in ('QB', 'RB', 'WR', 'TE', 'ALL'):
            g = d if grp == 'ALL' else d[d['grp'] == grp]
            if len(g) < 30:
                continue
            X = np.column_stack([np.ones(len(g)), g['s']])
            beta = np.linalg.lstsq(X, g['miss'].to_numpy(), rcond=None)[0]
            res = g['miss'].to_numpy() - X @ beta
            se = np.sqrt(res.var(ddof=2) / ((g['s'] - g['s'].mean()) ** 2).sum())
            print(f'  {grp:<4} n={len(g):<5} observed effect {beta[1]:+.3f} +/- {se:.3f} per unit of matchup ease (the model assumes up to this)')
        print('  Compare the observed effect with MATCHUP_K in projections.py. If it is far below, lower the constant.')

    if len(ev):
        worst = ev.assign(err=(ev[top] - ev['actual']).abs()).nlargest(8, 'err')[['week', 'name', 'team', 'grp', top, 'actual']]
        print('\nLargest misses (usually injuries during the game, or a touchdown-heavy day):')
        print(worst.round(1).to_string(index=False))


# ------------------------------------------------------------------------------------------------
def calibrate(first=2021, last=2026) -> None:
    """Fit how the betting market moves the pass rate and touchdowns. Prints the constants used in projections.py."""
    seasons = list(range(first, last + 1))
    print(f'Loading {first}-{last}')
    ps = nfl.load_player_stats(seasons=seasons).to_pandas()
    sc = nfl.load_schedules(seasons=seasons).to_pandas()
    ctx = Context(ps, sc)
    tg, ln = ctx.tg.copy(), ctx.lines.copy()
    ps_ = sc[sc['game_type'] == 'REG']
    pts = []
    for g in ps_.itertuples():
        if pd.isna(g.home_score):
            continue
        pts += [(int(g.season), int(g.week), g.home_team, float(g.home_score)), (int(g.season), int(g.week), g.away_team, float(g.away_score))]
    pts = pd.DataFrame(pts, columns=['season', 'week', 'team', 'pts'])
    m = tg.merge(ln, on=['season', 'week', 'team', 'tix']).merge(pts, on=['season', 'week', 'team'])
    m['t'] = (m['season'] - first) * 18 + m['week']
    m = m.sort_values(['team', 't']).reset_index(drop=True)
    m['pr'] = m['t_db'] / m['t_plays']
    lam = 0.9

    def prior(col):
        out = pd.Series(np.nan, index=m.index)
        for _, g in m.groupby('team'):
            t, v = g['t'].to_numpy(), g[col].to_numpy()
            for j in range(1, len(g)):
                w = lam ** (t[j] - t[:j])
                out.loc[g.index[j]] = (w * v[:j]).sum() / w.sum()
        return out
    for c in ('pr', 'plays', 'spread_for', 'total', 'implied', 'pts'):
        m['b_' + c] = prior('t_plays' if c == 'plays' else c)
    d = m.dropna(subset=['b_pr', 'b_total']).copy()

    y = (d['pr'] - d['b_pr']).to_numpy()
    X = np.column_stack([np.ones(len(d)), (d['spread_for'] - d['b_spread_for']).to_numpy(), np.log(d['total'] / d['b_total']).to_numpy()])
    b = np.linalg.lstsq(X, y, rcond=None)[0]
    res = y - X @ b
    se = np.sqrt(np.diag(np.linalg.inv(X.T @ X) * res.var(ddof=3)))
    print(f'\nTeam games used: {len(d):,}')
    print(f'PASS_RATE_PER_SPREAD   = {b[1]:+.4f}   (se {se[1]:.4f})')
    print(f'PASS_RATE_PER_LN_TOTAL = {b[2]:+.4f}   (se {se[2]:.4f})')
    x = np.log(d['implied'].clip(lower=3) / d['b_implied']).to_numpy()
    yy = np.log(d['pts'].clip(lower=3) / d['b_pts']).to_numpy()
    Xt = np.column_stack([np.ones(len(d)), x])
    bt = np.linalg.lstsq(Xt, yy, rcond=None)[0]
    set_ = np.sqrt((yy - Xt @ bt).var(ddof=2) / ((x - x.mean()) ** 2).sum())
    print(f'TD_ELASTICITY          = {bt[1]:+.3f}   (se {set_:.3f})')
    xp = np.log(d['total'] / d['b_total']).to_numpy()
    yp = np.log(d['t_plays'] / d['b_plays']).to_numpy()
    Xp = np.column_stack([np.ones(len(d)), xp])
    bp = np.linalg.lstsq(Xp, yp, rcond=None)[0]
    sep = np.sqrt((yp - Xp @ bp).var(ddof=2) / ((xp - xp.mean()) ** 2).sum())
    print(f'plays vs total (not used): {bp[1]:+.3f} (se {sep:.3f})  A value near zero means the total does not change how many plays are run.')


def main() -> int:
    load_env()
    ap = argparse.ArgumentParser()
    ap.add_argument('--season', type=int, default=int(os.environ.get('SEASON', 0)) or None)
    ap.add_argument('--from-week', type=int, default=4)
    ap.add_argument('--calibrate', action='store_true')
    a = ap.parse_args()
    if a.calibrate:
        calibrate()
        return 0
    run(a.season or nfl.get_current_season(), a.from_week)
    return 0


if __name__ == '__main__':
    sys.exit(main())
