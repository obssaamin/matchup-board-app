"""Pre-game PPR projections for quarterbacks, running backs, wide receivers and tight ends.

A projection is a stat line (passing, rushing and receiving) turned into PPR points, built in five steps:

  1. Team volume    How many dropbacks and rushes the team is expected to run. Starts from the team's recent
                    pace and pass rate, then the betting market moves the pass/run split (favorites run more,
                    higher totals pass more).
  2. Player usage   Each player's recent share of those targets, carries and attempts, weighted toward recent
                    weeks. If a teammate is ruled out, his share is handed to the rest of the group.
  3. Player skill   Efficiency per opportunity (yards per target, catch rate, yards per carry, touchdown
                    rates, and so on). Small samples are pulled toward the league average for the position.
  4. Context        Touchdowns scale with the team's implied points from the betting market. Yardage efficiency
                    moves a little with the player's matchup rating (0 to 10, 10 is easiest).
  5. Tendency       A small shift for players who have lately been beating or missing their projection
                    (see tendency.py). It changes the points, not the stat line.

Every projection is computed twice more with the market and matchup switched off, so the app can show how much
each one moved the number. Only games before the target week are used, so a past game shows its pre-game projection.

Constants marked "fitted" were estimated on 2021-2026 regular season games (see backtest.py --calibrate).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

SKILL = ('QB', 'RB', 'WR', 'TE')

# ---- recency ---------------------------------------------------------------------------------
USAGE_DECAY = 0.90      # weight of a game per week of age for shares and team pace (half-life about 6.5 weeks)
EFF_DECAY = 0.97        # efficiency is noisier, so it is averaged over a longer window
WEEKS_PER_SEASON = 18

# ---- betting market, fitted ------------------------------------------------------------------
PASS_RATE_PER_SPREAD = -0.0020     # pass rate change per point the team is favored by, versus its own norm
PASS_RATE_PER_LN_TOTAL = 0.1415    # pass rate change per ln(total / the team's usual total)
TD_ELASTICITY = 1.0                # touchdowns scale 1:1 with implied team points (observed 1.01)
PASS_RATE_BOUNDS = (0.42, 0.72)
PTS_FACTOR_BOUNDS = (0.65, 1.55)

# ---- matchup effect --------------------------------------------------------------------------
# Yardage efficiency changes by +/- this share at the easiest / hardest rating. Touchdown rates move 0.8 as much.
# The backtest finds a small effect (see backtest.py), so this is deliberately modest.
MATCHUP_K = {'QB': 0.06, 'RB': 0.06, 'WR': 0.06, 'TE': 0.06}   # pooled 2025-26 backtest: about +4.5% per unit of ease
NEUTRAL_RATING = 5.0

# ---- availability ----------------------------------------------------------------------------
# Probability-weighted value of a player on the injury report. Out players are not projected.
AVAILABILITY = {'questionable': 0.93, 'doubtful': 0.25}
ROSTER_OK = {'ACT', 'INA'}
MAX_STALE_WEEKS = 6     # a player who has not appeared in this many weeks is treated as unavailable

# ---- shrinkage (in opportunities) ------------------------------------------------------------
RATE_SPEC = {   # name: (numerator, denominator, pseudo-observations pulling toward the league rate)
    'ypa': ('pyd', 'a', 150), 'ptd': ('ptd', 'a', 220), 'int': ('int', 'a', 260),
    'ypc': ('ryd', 'c', 80), 'rtd': ('rtd', 'c', 120),
    'catch': ('rc', 'tg', 40), 'ypt': ('recyd', 'tg', 60), 'rectd': ('rectd', 'tg', 150),
}
SHARE_PRIOR = {  # share of team volume assumed for a player we know nothing about, and its weight in games
    ('tgt', 'WR'): 0.06, ('tgt', 'TE'): 0.04, ('tgt', 'RB'): 0.04, ('tgt', 'QB'): 0.0,
    ('car', 'WR'): 0.0, ('car', 'TE'): 0.0, ('car', 'RB'): 0.06, ('car', 'QB'): 0.03,
}
SHARE_PRIOR_GAMES = 0.4
VOLUME_COVERAGE = {'tgt': 0.97, 'car': 0.99}   # share of team targets / carries that the projected players absorb
SCALE_BOUNDS = (0.6, 1.7)                       # how far shares may be rescaled to reach that volume
TEAM_PRIOR_GAMES = 2.0

# ---- spread of outcomes ----------------------------------------------------------------------
# sd = SD_SCALE[pos] * sqrt(projection + 2). Floor and ceiling are about the 20th and 80th percentile.
SD_SCALE = {'QB': 2.3, 'RB': 1.9, 'WR': 2.1, 'TE': 1.9}   # backtest: the band holds about 60% of results
FLOOR_Z, CEIL_Z = 0.95, 0.95
MIN_PROJECTION = 0.6
MAX_PER_TEAM = 16

LEAGUE_POINTS = 22.6
LEAGUE_TOTAL = 44.6


def ppr_points(line: dict) -> float:
    """PPR fantasy points for a stat line."""
    return (0.04 * line.get('pyd', 0) + 4 * line.get('ptd', 0) - 2 * line.get('int', 0)
            + 0.1 * (line.get('ryd', 0) + line.get('recyd', 0)) + 6 * (line.get('rtd', 0) + line.get('rectd', 0))
            + line.get('rec', 0) - 2 * line.get('fl', 0))


# ------------------------------------------------------------------------------------------------
# history
# ------------------------------------------------------------------------------------------------
_NUM = ['attempts', 'completions', 'passing_yards', 'passing_tds', 'passing_interceptions', 'sacks_suffered',
        'carries', 'rushing_yards', 'rushing_tds', 'targets', 'receptions', 'receiving_yards', 'receiving_tds',
        'sack_fumbles_lost', 'rushing_fumbles_lost', 'receiving_fumbles_lost', 'fantasy_points_ppr']


def prep_history(ps: pd.DataFrame) -> pd.DataFrame:
    """Regular season rows for QB/RB/WR/TE with short column names. `ps` is nflverse player stats."""
    h = ps[(ps['season_type'] == 'REG') & ps['position_group'].isin(SKILL)].copy()
    for c in _NUM:
        h[c] = pd.to_numeric(h[c], errors='coerce').fillna(0.0) if c in h else 0.0
    h = h.rename(columns={'attempts': 'a', 'passing_yards': 'pyd', 'passing_tds': 'ptd', 'passing_interceptions': 'int',
                          'carries': 'c', 'rushing_yards': 'ryd', 'rushing_tds': 'rtd', 'targets': 'tg',
                          'receptions': 'rc', 'receiving_yards': 'recyd', 'receiving_tds': 'rectd', 'sacks_suffered': 'sk'})
    h['fl'] = h['sack_fumbles_lost'] + h['rushing_fumbles_lost'] + h['receiving_fumbles_lost']
    h['grp'] = h['position_group']
    h['season'] = h['season'].astype(int)
    h['week'] = h['week'].astype(int)
    h['tix'] = h['season'] * 100 + h['week']
    keep = ['player_id', 'player_display_name', 'grp', 'team', 'season', 'week', 'tix', 'a', 'pyd', 'ptd', 'int', 'sk', 'c', 'ryd',
            'rtd', 'tg', 'rc', 'recyd', 'rectd', 'fl', 'fantasy_points_ppr']
    return h[keep].reset_index(drop=True)


def team_games(h: pd.DataFrame) -> pd.DataFrame:
    """Team totals per game, used as the denominator for usage shares."""
    t = h.groupby(['season', 'week', 'team'], as_index=False).agg(t_att=('a', 'sum'), t_sk=('sk', 'sum'), t_car=('c', 'sum'), t_tgt=('tg', 'sum'))
    t['t_db'] = t['t_att'] + t['t_sk']
    t['t_plays'] = t['t_db'] + t['t_car']
    t['tix'] = t['season'] * 100 + t['week']
    return t


def team_lines(sched: pd.DataFrame) -> pd.DataFrame:
    """One row per team per game with the closing market: spread_for (positive = favored), total, implied points."""
    rows = []
    for g in sched.itertuples():
        if pd.isna(g.spread_line) or pd.isna(g.total_line):
            continue
        for team, sf in ((g.home_team, float(g.spread_line)), (g.away_team, -float(g.spread_line))):
            rows.append((int(g.season), int(g.week), team, sf, float(g.total_line), float(g.total_line) / 2 + sf / 2))
    out = pd.DataFrame(rows, columns=['season', 'week', 'team', 'spread_for', 'total', 'implied'])
    out['tix'] = out['season'] * 100 + out['week']
    return out


def implied_points(spread_line, total_line) -> tuple[float | None, float | None]:
    """(home, away) implied points from the nflverse spread (positive = home favored) and total."""
    if spread_line is None or total_line is None or pd.isna(spread_line) or pd.isna(total_line):
        return None, None
    return float(total_line) / 2 + float(spread_line) / 2, float(total_line) / 2 - float(spread_line) / 2


def _age(df: pd.DataFrame, season: int, week: int) -> pd.Series:
    return ((season - df['season']) * WEEKS_PER_SEASON + (week - df['week'])).clip(lower=0)


def _shr(num: float, den: float, prior: float, k: float) -> float:
    return (num + k * prior) / (den + k)


@dataclass
class Context:
    """History and market tables, prepared once and reused for every week."""
    h: pd.DataFrame
    tg: pd.DataFrame
    lines: pd.DataFrame
    h_share: pd.DataFrame = field(init=False)

    def __init__(self, ps_hist: pd.DataFrame, sched_hist: pd.DataFrame):
        self.h = prep_history(ps_hist)
        self.tg = team_games(self.h)
        self.lines = team_lines(sched_hist)
        m = self.h.merge(self.tg[['season', 'week', 'team', 't_att', 't_car', 't_tgt']], on=['season', 'week', 'team'], how='left')
        m['s_tgt'] = m['tg'] / m['t_tgt'].where(m['t_tgt'] > 0)
        m['s_car'] = m['c'] / m['t_car'].where(m['t_car'] > 0)
        m['s_att'] = m['a'] / m['t_att'].where(m['t_att'] > 0)
        self.h_share = m.fillna({'s_tgt': 0.0, 's_car': 0.0, 's_att': 0.0})


# ------------------------------------------------------------------------------------------------
# one week
# ------------------------------------------------------------------------------------------------
@dataclass
class WeekState:
    season: int
    week: int
    priors: dict                 # league rates by group
    team_base: dict              # team -> pace, pass rate, market norms
    players: pd.DataFrame        # one row per player: shares, rates, appearances, last team


def _league_priors(h: pd.DataFrame) -> dict:
    pri = {}
    for g, d in h.groupby('grp'):
        s = d[['a', 'pyd', 'ptd', 'int', 'c', 'ryd', 'rtd', 'tg', 'rc', 'recyd', 'rectd', 'fl']].sum()
        touches = max(1.0, float(s['a'] + s['c'] + s['tg']))
        r = {}
        for name, (num, den, _k) in RATE_SPEC.items():
            r[name] = float(s[num] / s[den]) if s[den] > 0 else 0.0
        r['fl'] = float(s['fl'] / touches)
        pri[g] = r
    return pri


def week_state(ctx: Context, season: int, week: int) -> WeekState:
    tix = season * 100 + week
    hs = ctx.h_share[ctx.h_share['tix'] < tix].copy()
    age = _age(hs, season, week)
    hs['wu'] = USAGE_DECAY ** age
    hs['we'] = EFF_DECAY ** age
    priors = _league_priors(hs)

    # ---- team pace, pass rate and market norms
    tg = ctx.tg[ctx.tg['tix'] < tix].copy()
    tg['wu'] = USAGE_DECAY ** _age(tg, season, week)
    ln = ctx.lines[ctx.lines['tix'] < tix].copy()
    ln['wu'] = USAGE_DECAY ** _age(ln, season, week)
    league = tg[['t_plays', 't_db', 't_att', 't_tgt']].sum()
    l_plays = float(league['t_plays'] / max(1, len(tg))) if len(tg) else 62.5
    l_pr = float(league['t_db'] / league['t_plays']) if len(tg) and league['t_plays'] > 0 else 0.57
    l_att_db = float(league['t_att'] / league['t_db']) if len(tg) and league['t_db'] > 0 else 0.92
    l_tgt_att = float(league['t_tgt'] / league['t_att']) if len(tg) and league['t_att'] > 0 else 1.0
    team_base = {}
    for team in set(tg['team']) | set(ln['team']):
        a = tg[tg['team'] == team]
        w = a['wu']
        sw = float(w.sum())
        k = TEAM_PRIOR_GAMES
        plays = (float((w * a['t_plays']).sum()) + k * l_plays) / (sw + k)
        pr = (float((w * a['t_db']).sum()) + k * l_pr * l_plays) / (float((w * a['t_plays']).sum()) + k * l_plays)
        att_db = (float((w * a['t_att']).sum()) + k * l_att_db * 30) / (float((w * a['t_db']).sum()) + k * 30)
        tgt_att = (float((w * a['t_tgt']).sum()) + k * l_tgt_att * 28) / (float((w * a['t_att']).sum()) + k * 28)
        b = ln[ln['team'] == team]
        bw = b['wu']
        sb = float(bw.sum())
        team_base[team] = {
            'plays': plays, 'pass_rate': pr, 'att_per_db': att_db, 'tgt_per_att': tgt_att,
            'spread_for': (float((bw * b['spread_for']).sum())) / (sb + 1.0),
            'total': (float((bw * b['total']).sum()) + LEAGUE_TOTAL) / (sb + 1.0),
            'implied': (float((bw * b['implied']).sum()) + LEAGUE_POINTS) / (sb + 1.0),
            'games': float(len(a)),
        }
    team_base['_league'] = {'plays': l_plays, 'pass_rate': l_pr, 'att_per_db': l_att_db, 'tgt_per_att': l_tgt_att,
                            'spread_for': 0.0, 'total': LEAGUE_TOTAL, 'implied': LEAGUE_POINTS, 'games': 0.0}

    # ---- player aggregates
    hs = hs.sort_values('tix')
    rows = []
    for pid, d in hs.groupby('player_id', sort=False):
        last = d.iloc[-1]
        wu, we = d['wu'].to_numpy(), d['we'].to_numpy()
        r = {'player_id': pid, 'name': last['player_display_name'], 'grp': last['grp'], 'team': last['team'],
             'last_age': int(_age(d.tail(1), season, week).iloc[0]), 'apps': int(len(d)),
             'recent_apps': int((d['wu'] > USAGE_DECAY ** 10).sum()), 'wsum': float(wu.sum())}
        for key, col in (('tgt', 's_tgt'), ('car', 's_car'), ('att', 's_att')):
            r['sh_' + key] = float((wu * d[col].to_numpy()).sum())
        for c in ('a', 'pyd', 'ptd', 'int', 'c', 'ryd', 'rtd', 'tg', 'rc', 'recyd', 'rectd', 'fl'):
            r['e_' + c] = float((we * d[c].to_numpy()).sum())
        rows.append(r)
    players = pd.DataFrame(rows).set_index('player_id') if rows else pd.DataFrame()
    return WeekState(season, week, priors, team_base, players)


def _share(ws: WeekState, pid: str, key: str, grp: str) -> float:
    """Recency weighted share of team targets / carries / attempts with a small prior for thin samples."""
    prior = SHARE_PRIOR.get((key, grp), 0.0) if key != 'att' else 0.0
    if pid not in ws.players.index:
        return prior
    p = ws.players.loc[pid]
    return (float(p['sh_' + key]) + SHARE_PRIOR_GAMES * prior) / (float(p['wsum']) + SHARE_PRIOR_GAMES)


def _rates(ws: WeekState, pid: str, grp: str) -> dict:
    pri = ws.priors.get(grp) or next(iter(ws.priors.values()), {k: 0.0 for k in list(RATE_SPEC) + ['fl']})
    p = ws.players.loc[pid] if pid in ws.players.index else None
    out = {}
    for name, (num, den, k) in RATE_SPEC.items():
        n = float(p['e_' + num]) if p is not None else 0.0
        d = float(p['e_' + den]) if p is not None else 0.0
        out[name] = _shr(n, d, pri.get(name, 0.0), k)
    out['fl'] = pri.get('fl', 0.007)
    return out


def _matchup_factors(grp: str, rating: float | None) -> tuple[float, float]:
    """(yardage factor, touchdown factor) from a 0 to 10 matchup rating where 10 is easiest."""
    if rating is None:
        return 1.0, 1.0
    s = (float(rating) - NEUTRAL_RATING) / NEUTRAL_RATING
    k = MATCHUP_K.get(grp, 0.06)
    return 1.0 + k * s, 1.0 + 0.8 * k * s


def _team_volume(base: dict, spread_for: float | None, total: float | None, implied: float | None, market: bool) -> dict:
    pr, pts = base['pass_rate'], 1.0
    if market and spread_for is not None and total is not None:
        pr = base['pass_rate'] + PASS_RATE_PER_SPREAD * (spread_for - base['spread_for']) \
            + PASS_RATE_PER_LN_TOTAL * math.log(max(total, 20.0) / base['total'])
        pr = min(PASS_RATE_BOUNDS[1], max(PASS_RATE_BOUNDS[0], pr))
        pts = min(PTS_FACTOR_BOUNDS[1], max(PTS_FACTOR_BOUNDS[0], (implied / base['implied']) ** TD_ELASTICITY))
    db = base['plays'] * pr
    att = db * base['att_per_db']
    return {'pass_rate': pr, 'pts': pts, 'att': att, 'tgt': att * base['tgt_per_att'], 'car': base['plays'] * (1 - pr)}


def _line(grp: str, vol: dict, sh: dict, rt: dict, m_yd: float, m_td: float, avail: float) -> dict:
    """One player's projected stat line."""
    pts = vol['pts']
    att = vol['att'] * sh['att'] if grp == 'QB' else 0.0
    car = vol['car'] * sh['car']
    tgt = vol['tgt'] * sh['tgt'] if grp != 'QB' else 0.0
    rec_yd_m = m_yd if grp in ('WR', 'TE') else 1.0        # a running back's rating describes the run defense
    run_m = m_yd if grp == 'RB' else 1.0
    run_td_m = m_td if grp == 'RB' else 1.0
    rec_td_m = m_td if grp in ('WR', 'TE') else 1.0
    line = {
        'att': att, 'pyd': att * rt['ypa'] * (m_yd if grp == 'QB' else 1.0),
        'ptd': att * rt['ptd'] * pts * (m_td if grp == 'QB' else 1.0), 'int': att * rt['int'],
        'car': car, 'ryd': car * rt['ypc'] * run_m, 'rtd': car * rt['rtd'] * pts * run_td_m,
        'tgt': tgt, 'rec': tgt * rt['catch'], 'recyd': tgt * rt['ypt'] * rec_yd_m, 'rectd': tgt * rt['rectd'] * pts * rec_td_m,
    }
    line['fl'] = (att + car + tgt) * rt['fl']
    return {k: v * avail for k, v in line.items()}


def project_week(ctx: Context, season: int, week: int, games: pd.DataFrame, injuries: dict[str, str],
                 ratings: dict, rosters: dict[str, tuple[str, str]] | None = None, lineup_qb: dict[str, str] | None = None,
                 market: bool = True, matchup: bool = True, state: WeekState | None = None,
                 tendency: dict[str, float] | None = None) -> list[dict]:
    """Project every game in `games` for one week.

    games      rows with game_id, home_team, away_team, spread_line, total_line
    injuries   player_id -> report status ("Out", "Questionable", "Doubtful") for this week
    ratings    (game_id, player_id) -> matchup rating, and (game_id, team, grp) -> average rating for that group
    rosters    optional player_id -> (team, status). When given, only ACT players on the team are projected.
    lineup_qb  optional game_id/team -> starting quarterback id from the depth chart
    tendency   optional player_id -> points to add for boom/bust history (see tendency.py)
    """
    ws = state or week_state(ctx, season, week)
    P = ws.players
    out: list[dict] = []
    if not len(P):
        return out
    league = ws.team_base['_league']
    for g in games.itertuples():
        sp_h = None if pd.isna(g.spread_line) else float(g.spread_line)
        tot = None if pd.isna(g.total_line) else float(g.total_line)
        imp_h, imp_a = implied_points(sp_h, tot)
        for team, opp, spread_for, implied in ((g.home_team, g.away_team, sp_h, imp_h),
                                               (g.away_team, g.home_team, None if sp_h is None else -sp_h, imp_a)):
            base = ws.team_base.get(team, league)
            has_mkt = spread_for is not None and tot is not None
            vols = {
                'neutral': _team_volume(base, None, None, None, False),
                'market': _team_volume(base, spread_for, tot, implied, True),
            }
            # candidates: recent players on this team, plus the depth chart quarterback
            cand = P[(P['team'] == team) & (P['last_age'] <= MAX_STALE_WEEKS) & (P['recent_apps'] >= 1)].index.tolist()
            qb = (lineup_qb or {}).get(f'{g.game_id}|{team}')
            if qb and qb not in cand:
                cand.append(qb)
            if rosters is not None:
                cand = [p for p in cand if p in rosters and rosters[p][0] == team and rosters[p][1] in ROSTER_OK or p == qb]
            info = {}
            for pid in cand:
                row = P.loc[pid] if pid in P.index else None
                grp = row['grp'] if row is not None else 'QB'
                status = (injuries.get(pid) or '').lower()
                out_flag = status == 'out'
                info[pid] = {'grp': grp, 'name': row['name'] if row is not None else None, 'status': status, 'out': out_flag,
                             'tgt': _share(ws, pid, 'tgt', grp), 'car': _share(ws, pid, 'car', grp), 'att': _share(ws, pid, 'att', grp),
                             'row': row}
            # quarterbacks: the depth chart starter takes the passing volume, otherwise the recent leader
            qbs = [p for p, i in info.items() if i['grp'] == 'QB' and not i['out']]
            if qbs:
                starter = qb if qb in qbs else max(qbs, key=lambda p: info[p]['att'])
                for p in qbs:
                    info[p]['att'] = 0.97 if p == starter else 0.0
            # Shares are averaged per appearance, so they rarely add up to exactly the team's volume. Rescale the
            # available players to the volume the team really has. This also hands an absent teammate's share
            # to the rest of the group in proportion to their own.
            for key, grps in (('tgt', ('RB', 'WR', 'TE')), ('car', ('QB', 'RB', 'WR', 'TE'))):
                tot_av = sum(i[key] for i in info.values() if i['grp'] in grps and not i['out'])
                scale = min(SCALE_BOUNDS[1], max(SCALE_BOUNDS[0], VOLUME_COVERAGE[key] / tot_av)) if tot_av > 0 else 1.0
                for i in info.values():
                    if i['grp'] in grps:
                        i[key] = 0.0 if i['out'] else i[key] * scale
            for pid, i in info.items():
                if i['out']:
                    continue
                grp = i['grp']
                rt = _rates(ws, pid, grp)
                rating = ratings.get((g.game_id, pid))
                if rating is None:
                    rating = ratings.get((g.game_id, team, grp))
                m_yd, m_td = _matchup_factors(grp, float(rating) if rating is not None else None) if matchup else (1.0, 1.0)
                avail = AVAILABILITY.get(i['status'], 1.0)
                sh = {'tgt': i['tgt'], 'car': i['car'], 'att': i['att']}
                neutral = ppr_points(_line(grp, vols['neutral'], sh, rt, 1.0, 1.0, avail))
                with_mkt = _line(grp, vols['market' if market else 'neutral'], sh, rt, 1.0, 1.0, avail)
                ppr_mkt = ppr_points(with_mkt)
                line = _line(grp, vols['market' if market else 'neutral'], sh, rt, m_yd, m_td, avail)
                proj = ppr_points(line)
                if proj < MIN_PROJECTION:
                    continue
                pre_tendency = proj
                proj = max(0.0, proj + (tendency or {}).get(pid, 0.0) * avail)
                sd = SD_SCALE.get(grp, 2.5) * math.sqrt(proj + 2.0)
                row = i['row']
                recent = int(row['recent_apps']) if row is not None else 0
                conf = 'high' if recent >= 6 and avail == 1.0 else 'medium' if recent >= 3 else 'low'
                out.append({
                    'game_id': g.game_id, 'player_id': pid, 'team': team, 'grp': grp, 'name': i['name'],
                    'proj_ppr': proj, 'floor_ppr': max(0.0, proj - FLOOR_Z * sd), 'ceil_ppr': proj + CEIL_Z * sd,
                    'neutral_ppr': neutral, 'market_ppr': ppr_mkt, 'status': i['status'] or None,
                    'confidence': conf,
                    'proj': {k: round(float(v), 2) for k, v in line.items()},
                    'drivers': {
                        'base': round(neutral, 2),
                        'market_pct': round(100 * (ppr_mkt / neutral - 1), 1) if neutral > 0 and market and has_mkt else 0.0,
                        'matchup_pct': round(100 * (pre_tendency / ppr_mkt - 1), 1) if ppr_mkt > 0 and matchup and rating is not None else 0.0,
                        'rating': None if rating is None else round(float(rating), 1),
                        'implied': None if implied is None else round(implied, 1),
                        'pass_rate': round(vols['market' if market else 'neutral']['pass_rate'], 3),
                        'tgt_share': round(i['tgt'], 3) if grp != 'QB' else None,
                        'car_share': round(i['car'], 3), 'recent_games': recent,
                        'tendency_pts': round(proj - pre_tendency, 2),
                    },
                })
    # keep the most relevant players per team
    out.sort(key=lambda r: (r['game_id'], r['team'], -r['proj_ppr']))
    kept, seen = [], {}
    for r in out:
        k = (r['game_id'], r['team'])
        seen[k] = seen.get(k, 0) + 1
        if seen[k] <= MAX_PER_TEAM:
            kept.append(r)
    return kept
