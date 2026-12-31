"""Boom/bust tendency: has a player lately been beating or missing his projection?

For the weeks before the target week, each player is projected as of that week and compared with what he scored.
A miss that everyone at the position shares is removed first, so only the player's own tendency is left. His
average over his last few games is then heavily pulled toward zero and added to the new projection.

The weight is small on purpose. In a 2025-26 walk-forward test a player's past misses said little about his
next one (correlation about 0.05), and a larger weight did not predict better.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from projections import project_week, week_state

GAMES = 8          # a player's most recent games that count
LOOKBACK = 12      # calendar weeks searched for those games (allows for byes and missed time)
PRIOR_GAMES = 64   # shrinkage: with 8 games of history, 8 / 72 = 11% of the average miss is applied
MIN_PROJ = 4.0     # smaller projections say little about tendency
MIN_POS_ROWS = 100


def adjustments(history: pd.DataFrame) -> dict[str, float]:
    """player_id -> points to add. `history` has t (season*100+week), pid, grp, proj and actual, played games only."""
    h = history[history['proj'] >= MIN_PROJ].sort_values('t').copy()
    if h.empty:
        return {}
    h['miss'] = np.nan
    for _, d in h.groupby('grp'):
        if len(d) >= MIN_POS_ROWS:
            slope, intercept = np.polyfit(d['proj'], d['actual'], 1)
            h.loc[d.index, 'miss'] = d['actual'] - (intercept + slope * d['proj'])
    last = h.dropna(subset=['miss']).groupby('pid').tail(GAMES).groupby('pid')['miss']
    return (last.sum() / (last.count() + PRIOR_GAMES)).to_dict()


def _previous(season: int, week: int):
    while True:
        week -= 1
        if week < 1:
            season, week = season - 1, 18
        yield season, week


class Tendency:
    """Builds the history from the model itself, so nothing extra has to be stored. Weeks are cached."""

    def __init__(self, ctx, sched: pd.DataFrame, injuries: pd.DataFrame | None = None):
        self.ctx, self.sched = ctx, sched
        self.injuries = injuries if injuries is not None else pd.DataFrame()
        self.actual = ctx.h.set_index(['season', 'week', 'player_id'])['fantasy_points_ppr'].to_dict()
        self.cache: dict[tuple[int, int], list[dict]] = {}

    def _week(self, season: int, week: int) -> list[dict]:
        if (season, week) not in self.cache:
            s = self.sched
            games = s[(s['season'] == season) & (s['week'] == week) & s['home_score'].notna()]
            rows = []
            if len(games):
                inj = {}
                i = self.injuries
                if len(i):
                    i = i[(i['season'] == season) & (i['week'] == week) & i['report_status'].notna() & i['gsis_id'].notna()]
                    inj = dict(zip(i['gsis_id'], i['report_status']))
                state = week_state(self.ctx, season, week)
                for r in project_week(self.ctx, season, week, games, inj, {}, matchup=False, state=state):
                    key = (season, week, r['player_id'])
                    if key in self.actual:          # did not play: says nothing about boom or bust
                        rows.append({'t': season * 100 + week, 'pid': r['player_id'], 'grp': r['grp'],
                                     'proj': r['proj_ppr'], 'actual': float(self.actual[key])})
            self.cache[(season, week)] = rows
        return self.cache[(season, week)]

    def before(self, season: int, week: int) -> dict[str, float]:
        """Adjustments for projecting `week`, using earlier weeks only."""
        rows, prev = [], _previous(season, week)
        for _ in range(LOOKBACK):
            rows += self._week(*next(prev))
        return adjustments(pd.DataFrame(rows, columns=['t', 'pid', 'grp', 'proj', 'actual']))
