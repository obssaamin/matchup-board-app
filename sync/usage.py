"""Usage signals for running backs and receivers: a small correction for how a player is being used lately.

    python sync/usage.py          # fit on 2024-2025, test on 2026, print the constants used below

RB  snap share last game, and whether snaps and touches are trending up or down
WR  expected fantasy points from recent opportunity compared with the projection, snap share
    last game, and share of the team's air yards

The weights were fitted on the part of the projection's misses that a position-wide correction does not explain,
and each feature is centred on its average, so this moves players relative to each other and does not raise or
lower the whole position. Only games before the target week are used.

"Carries left open by unavailable teammates" was tried and dropped: once inactive players are left out of the
projection (their volume is already shared among the rest), it no longer says anything about the miss.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from projections import CEIL_Z, FLOOR_Z, SD_SCALE

FEATURES = {'RB': ['last_snap', 'snap_trend', 'touch_trend'],
            'WR': ['role', 'last_snap', 'air_share']}
CAP = 3.0      # most points this can add or remove
# feature -> (weight in points per standard deviation, mean, standard deviation)
WEIGHTS = {'RB': {'last_snap': (0.3911, 0.4954, 0.221), 'snap_trend': (0.5118, 0.0086, 0.1521), 'touch_trend': (-0.0965, 0.1313, 5.0944)},
           'WR': {'role': (0.4805, 1.0206, 2.4992), 'last_snap': (0.4874, 0.6941, 0.2228), 'air_share': (-0.0579, 0.2429, 0.1072)}}


class Usage:
    def __init__(self, ps_hist: pd.DataFrame, snaps: pd.DataFrame, opportunity: pd.DataFrame, rosters: pd.DataFrame):
        ps = ps_hist[(ps_hist['season_type'] == 'REG') & ps_hist['position_group'].isin(['QB', 'RB', 'WR', 'TE'])].copy()
        ps['tix'] = ps['season'].astype(int) * 100 + ps['week'].astype(int)
        for c in ('carries', 'targets'):
            ps[c] = pd.to_numeric(ps[c], errors='coerce').fillna(0.0)
        self.player = {p: d.sort_values('tix') for p, d in ps.groupby('player_id')}

        self.snaps: dict = {}
        if len(snaps) and len(rosters):
            ids = rosters[['pfr_id', 'gsis_id']].dropna().drop_duplicates('pfr_id')
            s = snaps[snaps['game_type'] == 'REG'].merge(ids, left_on='pfr_player_id', right_on='pfr_id')
            s['tix'] = s['season'].astype(int) * 100 + s['week'].astype(int)
            self.snaps = {p: d.sort_values('tix') for p, d in s.groupby('gsis_id')}

        self.expected: dict = {}
        if len(opportunity):
            o = opportunity.dropna(subset=['player_id']).copy()
            o['tix'] = o['season'].astype(int) * 100 + o['week'].astype(float).astype(int)
            o = o[o['week'].astype(float) <= 18]
            self.expected = {p: d.sort_values('tix') for p, d in o.groupby('player_id')}

    def features(self, season: int, week: int, pid: str, proj: float) -> dict:
        """Whatever can be computed for this player; missing features are left out and count as average."""
        tix, f = season * 100 + week, {}
        s = self.snaps.get(pid)
        if s is not None:
            s = s[s['tix'] < tix].tail(8)['offense_pct']
            if len(s) >= 3:
                f['last_snap'] = float(s.iloc[-1])
                f['snap_trend'] = float(s.tail(2).mean() - s.iloc[:-2].mean())
        h = self.player.get(pid)
        if h is not None:
            h = h[h['tix'] < tix].tail(8)
            if len(h) >= 3:
                touches = h['targets'] + h['carries']
                f['touch_trend'] = float(touches.tail(2).mean() - touches.iloc[:-2].mean())
                air = pd.to_numeric(h['air_yards_share'], errors='coerce').mean()
                if not pd.isna(air):
                    f['air_share'] = float(air)
        o = self.expected.get(pid)
        if o is not None:
            o = o[o['tix'] < tix].tail(4)['total_fantasy_points_exp']
            if len(o) >= 2:
                f['role'] = float(o.mean() - proj)
        return f

    def points(self, grp: str, f: dict) -> float:
        w = WEIGHTS.get(grp)
        if not w:
            return 0.0
        total = sum(coef * (f[name] - mean) / sd for name, (coef, mean, sd) in w.items() if name in f)
        return float(np.clip(total, -CAP, CAP))

    def apply(self, rows: list[dict], season: int, week: int) -> None:
        """Adjust project_week rows in place (points, floor and ceiling)."""
        for r in rows:
            grp = r['grp']
            if grp not in FEATURES:
                continue
            old = r['proj_ppr']
            new = max(0.0, old + self.points(grp, self.features(season, week, r['player_id'], old)))
            sd = SD_SCALE[grp] * float(np.sqrt(new + 2.0))
            r['proj_ppr'], r['floor_ppr'], r['ceil_ppr'] = new, max(0.0, new - FLOOR_Z * sd), new + CEIL_Z * sd
            r['drivers']['usage_pts'] = round(new - old, 2)


# ------------------------------------------------------------------------------------------------
def main() -> None:
    """Fit on 2024-2025, test on 2026, print the WEIGHTS to paste above."""
    import nflreadpy as nfl
    from projections import Context, project_week, week_state
    from tendency import Tendency

    seasons = [2023, 2024, 2025, 2026]
    ps = nfl.load_player_stats(seasons=seasons).to_pandas()
    sched = nfl.load_schedules(seasons=seasons).to_pandas()
    usage = Usage(ps, nfl.load_snap_counts(seasons=seasons).to_pandas(), nfl.load_ff_opportunity(seasons=seasons).to_pandas(),
                  nfl.load_rosters(seasons=seasons).to_pandas())
    recs = []
    for season in (2024, 2025, 2026):
        inj = nfl.load_injuries(seasons=season).to_pandas()
        weekly = nfl.load_rosters_weekly(seasons=season).to_pandas().dropna(subset=['gsis_id'])
        s2 = sched[sched['season'].isin([season - 1, season])]
        ctx = Context(ps[ps['season'].isin([season - 1, season])], s2)
        tendency = Tendency(ctx, s2, inj)
        actual = ctx.h.set_index(['season', 'week', 'player_id'])['fantasy_points_ppr'].to_dict()
        done = sched[(sched['season'] == season) & (sched['game_type'] == 'REG') & sched['home_score'].notna()]
        for week, games in done.groupby('week'):
            week = int(week)
            i = inj[(inj['week'] == week) & inj['report_status'].notna() & inj['gsis_id'].notna()]
            injuries = dict(zip(i['gsis_id'], i['report_status']))
            w = weekly[weekly['week'] == week]
            rosters = {r.gsis_id: (r.team, r.status) for r in w.itertuples()}
            for r in project_week(ctx, season, week, games, injuries, {}, rosters=rosters, matchup=False,
                                  state=week_state(ctx, season, week), tendency=tendency.before(season, week)):
                key = (season, week, r['player_id'])
                if r['grp'] in FEATURES and r['proj_ppr'] >= 4 and key in actual:
                    recs.append({'season': season, 'grp': r['grp'], 'pid': r['player_id'], 'proj': r['proj_ppr'], 'actual': actual[key],
                                 **usage.features(season, week, r['player_id'], r['proj_ppr'])})
        print(season, 'done', flush=True)
    d = pd.DataFrame(recs)

    def ridge(x, y, lam):
        return np.linalg.solve(x.T @ x + lam * np.eye(x.shape[1]), x.T @ y)

    for grp, names in FEATURES.items():
        g = d[d['grp'] == grp].reset_index(drop=True)
        train = g['season'] < 2026
        slope, icpt = np.polyfit(g[train]['proj'], g[train]['actual'], 1)
        y = (g['actual'] - (icpt + slope * g['proj'])).to_numpy()
        mean, sd = g[train][names].mean(), g[train][names].std()
        z = ((g[names] - mean) / sd).fillna(0.0).to_numpy()
        lam = min([10, 30, 100, 300, 1000], key=lambda v: np.mean(
            (z[g['season'] == 2025] @ ridge(z[g['season'] == 2024], y[g['season'] == 2024], v) - y[g['season'] == 2025]) ** 2))
        coef = ridge(z[train], y[train], lam)
        WEIGHTS[grp] = {n: (round(float(c), 4), round(float(mean[n]), 4), round(float(sd[n]), 4)) for n, c in zip(names, coef)}
        print(f'\n{grp} lambda={lam}  r with misses: ' + ', '.join(
            f'{n} {np.corrcoef(g[train][n].fillna(mean[n]), y[train])[0, 1]:.3f}/{np.corrcoef(g[~train][n].fillna(mean[n]), y[~train])[0, 1]:.3f}' for n in names))
        adj = np.clip(z @ coef, -CAP, CAP)
        for year in (2025, 2026):
            m = (g['season'] == year).to_numpy()
            before = (g['proj'] - g['actual']).to_numpy()[m]
            after = before + adj[m]
            diff = pd.Series(before ** 2 - after ** 2).groupby(g['pid'].to_numpy()[m]).sum()
            t = diff.sum() / np.sqrt((diff ** 2).sum())
            print(f'  {year}{" (fit)" if year < 2026 else " (test)"} n={m.sum()} MAE {np.abs(before).mean():.3f}->{np.abs(after).mean():.3f} '
                  f'RMSE {np.sqrt(np.mean(before ** 2)):.3f}->{np.sqrt(np.mean(after ** 2)):.3f} t={t:+.1f} '
                  f'typical move {np.abs(adj[m]).mean():.2f}, 95th pct {np.quantile(np.abs(adj[m]), .95):.2f}')
    print('\nWEIGHTS = ' + repr(WEIGHTS))


if __name__ == '__main__':
    main()
