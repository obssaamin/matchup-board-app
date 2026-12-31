"""Pre-game projections for kickers and team defense / special teams (D/ST).

    python sync/kdst.py            # fit on 2023-2025, test on 2026, print the constants used below

Each is a small linear model. A kicker depends mostly on how many points his team is expected to score, a D/ST
on how few the opponent is expected to score, plus recent sacks and giveaways. Only earlier games are used.

Scoring (common ESPN defaults)
  K     field goal 0-39 yds 3, 40-49 4, 50+ 5, extra point 1, missed field goal -1
  D/ST  sack 1, interception 2, fumble recovery 2, safety 2, blocked kick 2, touchdown 6,
        points allowed: 0 = 10, 1-6 = 7, 7-13 = 4, 14-20 = 1, 21-27 = 0, 28-34 = -1, 35+ = -4
        (all points the opponent scored, including any scored against this team's offense)
"""
from __future__ import annotations

import numpy as np
import pandas as pd

WINDOW = 8          # recent team games
PRIOR_GAMES = 4     # shrinkage toward the league average
LEAGUE = {'k_pts': 8.0, 'sacks': 2.4, 'sacked': 2.4, 'give': 1.3}

# Constants fitted on 2023-2025 (see main). Order matches the feature lists in _x_fg / _x_pat / _x_dst.
COEF_FG = np.array([4.0113, 0.0198, 0.149, 0.7704])
COEF_PAT = np.array([-1.101, 0.1571, -0.024, -0.0112])
COEF_DST = np.array([13.5323, -0.4243, -0.0574, 0.6848, 0.3138, 0.2707])
BAND = {'K': (-4.02, 3.74), 'DST': (-4.26, 4.14)}   # 20th and 80th percentile of actual minus projected


def _col(df: pd.DataFrame, name: str) -> pd.Series:
    return pd.to_numeric(df[name], errors='coerce').fillna(0.0) if name in df else pd.Series(0.0, index=df.index)


def kicker_points(df: pd.DataFrame) -> pd.DataFrame:
    """fg (points from field goals, less misses) and pat for each row of player or team stats."""
    fg = (3 * (_col(df, 'fg_made_0_19') + _col(df, 'fg_made_20_29') + _col(df, 'fg_made_30_39'))
          + 4 * _col(df, 'fg_made_40_49') + 5 * (_col(df, 'fg_made_50_59') + _col(df, 'fg_made_60_'))
          - _col(df, 'fg_missed') - _col(df, 'fg_blocked'))
    return pd.DataFrame({'fg': fg, 'pat': _col(df, 'pat_made')})


def _allowed_points(p: float) -> int:
    for top, value in ((0, 10), (6, 7), (13, 4), (20, 1), (27, 0), (34, -1)):
        if p <= top:
            return value
    return -4


def team_table(ts: pd.DataFrame, sched: pd.DataFrame) -> pd.DataFrame:
    """One row per team per played game with kicking points, D/ST points and the inputs to the models."""
    t = ts[ts['season_type'] == 'REG'].copy()
    k = kicker_points(t)
    t['fg'], t['pat'] = k['fg'], k['pat']
    t['k_pts'] = t['fg'] + t['pat']
    t['sacks'] = _col(t, 'def_sacks')
    t['sacked'] = _col(t, 'sacks_suffered')
    t['takeaways'] = _col(t, 'def_interceptions') + _col(t, 'fumble_recovery_opp')
    t['give'] = _col(t, 'passing_interceptions') + _col(t, 'sack_fumbles_lost') + _col(t, 'rushing_fumbles_lost') + _col(t, 'receiving_fumbles_lost')
    t['blocked_own'] = _col(t, 'fg_blocked') + _col(t, 'pat_blocked') + _col(t, 'pt_blocked')
    blocked = t.set_index(['season', 'week', 'team'])['blocked_own'].to_dict()
    score = {}
    for g in sched.itertuples():
        if not pd.isna(g.home_score):
            score[(g.season, g.week, g.home_team)] = float(g.away_score)     # points allowed
            score[(g.season, g.week, g.away_team)] = float(g.home_score)
    t['allowed'] = [score.get((r.season, r.week, r.team), np.nan) for r in t.itertuples()]
    t = t.dropna(subset=['allowed']).copy()
    blk = np.array([blocked.get((r.season, r.week, r.opponent_team), 0.0) for r in t.itertuples()])
    t['dst_pts'] = (t['sacks'] + 2 * t['takeaways'] + 2 * _col(t, 'def_safeties') + 2 * blk
                    + 6 * (_col(t, 'def_tds') + _col(t, 'special_teams_tds'))
                    + np.array([_allowed_points(p) for p in t['allowed']]))
    t['tix'] = t['season'] * 100 + t['week']
    return t[['season', 'week', 'tix', 'team', 'opponent_team', 'fg', 'pat', 'k_pts', 'sacks', 'sacked', 'takeaways', 'give', 'allowed', 'dst_pts']]


def recent(table: pd.DataFrame, tix: int) -> dict[str, dict]:
    """team -> shrunk recent averages, from games before `tix`."""
    out = {}
    for team, d in table[table['tix'] < tix].sort_values('tix').groupby('team'):
        d = d.tail(WINDOW)
        out[team] = {c: (d[c].sum() + PRIOR_GAMES * v) / (len(d) + PRIOR_GAMES) for c, v in LEAGUE.items()}
        out[team]['games'] = len(d)
    return out


def _x_fg(implied, own, indoors):
    return [1.0, implied, own['k_pts'], indoors]


_x_pat = _x_fg


def _x_dst(opp_implied, own, opp, home):
    return [1.0, opp_implied, own['sacks'], opp['sacked'], opp['give'], home]


def _implied(g) -> tuple[float, float]:
    """(home, away) implied points; a league average game when there is no betting line yet."""
    if pd.isna(g.spread_line) or pd.isna(g.total_line):
        return 22.5, 22.5
    return (float(g.total_line) + float(g.spread_line)) / 2, (float(g.total_line) - float(g.spread_line)) / 2


def project(table: pd.DataFrame, ps_hist: pd.DataFrame, season: int, week: int, games: pd.DataFrame,
            injuries: dict[str, str] | None = None, rosters: dict[str, tuple[str, str]] | None = None) -> list[dict]:
    """K and D/ST rows in the same shape as projections.project_week."""
    injuries = injuries or {}
    tix = season * 100 + week
    form = recent(table, tix)
    empty = {**LEAGUE, 'games': 0}
    kickers = ps_hist[(ps_hist['position'] == 'K')].copy()
    kickers['tix'] = kickers['season'] * 100 + kickers['week']
    kickers = kickers[kickers['tix'] < tix].sort_values('tix')
    names = dict(zip(ps_hist['player_id'], ps_hist['player_display_name']))

    def kicker_for(team: str):
        cand = list(dict.fromkeys(reversed(kickers[kickers['team'] == team]['player_id'].tolist())))   # latest first
        if rosters is not None:                                  # upcoming game: must be active and not ruled out
            active = [p for p, (tm, st) in rosters.items() if tm == team and st in ('ACT', 'INA')]
            is_k = set(ps_hist[ps_hist['position'] == 'K']['player_id'])
            cand = [p for p in cand if p in active] + [p for p in active if p in is_k and p not in cand]
        return next((p for p in cand if (injuries.get(p) or '').lower() != 'out'), None)

    def row(game_id, pid, team, grp, name, proj, line, drivers, n, status):
        lo, hi = BAND[grp]
        return {'game_id': game_id, 'player_id': pid, 'team': team, 'grp': grp, 'name': name, 'proj_ppr': proj,
                'floor_ppr': max(0.0, proj + lo), 'ceil_ppr': proj + hi, 'proj': line, 'drivers': drivers,
                'confidence': 'high' if n >= 6 else 'medium' if n >= 3 else 'low', 'status': status}

    out = []
    for g in games.itertuples():
        imp_h, imp_a = _implied(g)
        indoors = 1.0 if getattr(g, 'roof', None) in ('dome', 'closed') else 0.0
        for team, opp, home, implied, opp_implied in ((g.home_team, g.away_team, 1.0, imp_h, imp_a),
                                                      (g.away_team, g.home_team, 0.0, imp_a, imp_h)):
            own, other = form.get(team, empty), form.get(opp, empty)
            pid = kicker_for(team)
            if pid:
                x = np.array(_x_fg(implied, own, indoors))
                fg, pat = float(x @ COEF_FG), float(x @ COEF_PAT)
                status = (injuries.get(pid) or '').lower() or None
                out.append(row(g.game_id, pid, team, 'K', names.get(pid), fg + pat, {'fg_pts': round(fg, 1), 'xp': round(pat, 1)},
                               {'implied': round(implied, 1), 'rating': None}, own['games'], status))
            proj = float(np.array(_x_dst(opp_implied, own, other, home)) @ COEF_DST)
            line = {'sacks': round(float(own['sacks'] + other['sacked']) / 2, 1), 'takeaways': round(float(other['give']), 1),
                    'allowed': round(opp_implied, 1)}
            out.append(row(g.game_id, f'DST:{team}', team, 'DST', f'{team} D/ST', proj, line,
                           {'opp_implied': round(opp_implied, 1), 'rating': None}, own['games'], None))
    return out


def actual_rows(table: pd.DataFrame, ps: pd.DataFrame, season: int) -> list[tuple]:
    """(player_id, week, team, opponent, grp, stats) for every kicker and D/ST game played this season."""
    rows = []
    t = table[table['season'] == season]
    opp = {(r.team, r.week): r.opponent_team for r in t.itertuples()}
    for r in t.itertuples():
        rows.append((f'DST:{r.team}', int(r.week), r.team, r.opponent_team, 'DST',
                     {'ppr': float(r.dst_pts), 'sck': float(r.sacks), 'to': float(r.takeaways), 'pa': float(r.allowed)}))
    k = ps[(ps['season'] == season) & (ps['season_type'] == 'REG') & (ps['position'] == 'K')].reset_index(drop=True)
    pts = kicker_points(k)
    made = {c: _col(k, c) for c in ('fg_made', 'fg_att', 'fg_long', 'pat_made', 'pat_att')}
    for i, (r, fg, pat) in enumerate(zip(k.itertuples(), pts['fg'], pts['pat'])):
        rows.append((r.player_id, int(r.week), r.team, opp.get((r.team, r.week)), 'K',
                     {'ppr': float(fg + pat), 'fgm': float(made['fg_made'].iat[i]), 'fga': float(made['fg_att'].iat[i]),
                      'long': float(made['fg_long'].iat[i]), 'xpm': float(made['pat_made'].iat[i]), 'xpa': float(made['pat_att'].iat[i])}))
    return rows


# ------------------------------------------------------------------------------------------------
def main() -> None:
    """Fit on 2023-2025, test on 2026, print constants to paste above."""
    import nflreadpy as nfl
    global COEF_FG, COEF_PAT, COEF_DST, BAND
    seasons = [2023, 2024, 2025, 2026]
    ts = nfl.load_team_stats(seasons=seasons).to_pandas()
    ps = nfl.load_player_stats(seasons=seasons).to_pandas()
    sched = nfl.load_schedules(seasons=seasons).to_pandas()
    sched = sched[sched['game_type'] == 'REG']
    table = team_table(ts, sched)
    look = table.set_index(['season', 'week', 'team'])
    recs = []
    for (season, week), games in sched[sched['home_score'].notna()].groupby(['season', 'week']):
        form = recent(table, season * 100 + week)
        for g in games.itertuples():
            imp_h, imp_a = _implied(g)
            indoors = 1.0 if g.roof in ('dome', 'closed') else 0.0
            for team, opp, home, mine, theirs in ((g.home_team, g.away_team, 1.0, imp_h, imp_a), (g.away_team, g.home_team, 0.0, imp_a, imp_h)):
                if team not in form or opp not in form or (season, week, team) not in look.index:
                    continue
                a = look.loc[(season, week, team)]
                recs.append((season, _x_fg(mine, form[team], indoors), a['fg'], a['pat'], _x_dst(theirs, form[team], form[opp], home),
                             a['dst_pts'], form[team]['k_pts'], form[team]['games']))
    season = np.array([r[0] for r in recs])
    xk, xd = np.array([r[1] for r in recs]), np.array([r[4] for r in recs])
    fg, pat, dst = (np.array([r[i] for r in recs], float) for i in (2, 3, 5))
    tr, te = season < 2026, season == 2026

    def fit(x, y):
        return np.linalg.lstsq(x[tr], y[tr], rcond=None)[0]
    COEF_FG, COEF_PAT, COEF_DST = fit(xk, fg), fit(xk, pat), fit(xd, dst)
    for name, x, coef, y in (('K', xk, COEF_FG + COEF_PAT, fg + pat), ('DST', xd, COEF_DST, dst)):
        err = y - x @ coef
        BAND[name] = tuple(np.round(np.quantile(err[tr], [0.2, 0.8]), 2))
        # baseline: the team's own average so far this season
        base = table.sort_values('tix')
        col = 'k_pts' if name == 'K' else 'dst_pts'
        season_avg = base.groupby(['season', 'team'])[col].transform(lambda s: s.expanding().mean().shift())
        m = base.assign(avg=season_avg)
        m = m[(m['season'] == 2026) & (m['week'] >= 4)]
        e = (x @ coef - y)[te]
        print(f'{name:3s} 2026 n={te.sum()} model MAE {np.abs(e).mean():.2f} corr {np.corrcoef((x @ coef)[te], y[te])[0, 1]:.3f} | '
              f'season average MAE {(m["avg"] - m[col]).abs().mean():.2f} corr {m[["avg", col]].corr().iloc[0, 1]:.3f} | '
              f'inside band {np.mean((err[te] >= BAND[name][0]) & (err[te] <= BAND[name][1])):.0%}')
    for label, c in (('COEF_FG', COEF_FG), ('COEF_PAT', COEF_PAT), ('COEF_DST', COEF_DST)):
        print(f'{label} = np.array({[round(float(v), 4) for v in c]})')
    print('BAND =', {k: tuple(float(v) for v in b) for k, b in BAND.items()})


if __name__ == '__main__':
    main()
