"""Matchup rating model.

Every starter gets a rating from 0.0 to 10.0 for one game, where 10 is the easiest matchup (the best one for that
player) and 0 the hardest.

A rating blends two parts, both expressed as a league percentile (0 = easiest, 1 = hardest):

  team part   how tough the opposing unit is for this kind of player
              (for example: how well the defense has covered wide receivers this season)
  indiv part  how tough the specific opponent(s) this player lines up against are
              (for example: WR1 against the left corner)

  raw    = team_weight * team_part + (1 - team_weight) * indiv_part
  rating = 10 * (1 - (0.5 + (raw - 0.5) * reliability))     # the parts measure toughness, the rating measures ease

team_part and indiv_part are stored as they are computed, as toughness (1 = hardest).

Reliability grows from 0 to 1 over the first four games of the season, so early weeks sit near 5.0
instead of overreacting to one or two games.

Only games before the target week are used, so the rating for a past game is the pre-game rating.
Everything here is plain pandas. Tune the weights and metrics below and re-run the sync.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

# nflverse player_stats `position` -> our position group
POS_TO_GRP = {
    'QB': 'QB', 'RB': 'RB', 'FB': 'RB', 'HB': 'RB', 'WR': 'WR', 'TE': 'TE',
    'C': 'OL', 'G': 'OL', 'T': 'OL', 'OT': 'OL', 'OL': 'OL',
    'DE': 'DL', 'DT': 'DL', 'DL': 'DL', 'NT': 'DL',
    'ILB': 'LB', 'LB': 'LB', 'MLB': 'LB', 'OLB': 'LB',
    'CB': 'CB', 'DB': 'CB', 'FS': 'S', 'S': 'S', 'SAF': 'S',
}
# depth chart pos_abb -> position group
ABB_TO_GRP = {
    'QB': 'QB', 'RB': 'RB', 'FB': 'RB', 'WR': 'WR', 'TE': 'TE',
    'LT': 'OL', 'LG': 'OL', 'C': 'OL', 'RG': 'OL', 'RT': 'OL',
    'LDE': 'DL', 'LDT': 'DL', 'NT': 'DL', 'RDT': 'DL', 'RDE': 'DL',
    'SLB': 'LB', 'MLB': 'LB', 'WLB': 'LB', 'LILB': 'LB', 'RILB': 'LB',
    'LCB': 'CB', 'RCB': 'CB', 'NB': 'CB', 'FS': 'S', 'SS': 'S',
}

TEAM_WEIGHT = 0.6          # weight of the unit-level part when a head-to-head part exists
RELIABLE_AFTER = 4         # games before ratings stop being pulled toward 5.0
MIN_APPS = 2               # appearances needed to be ranked individually

# Who lines up against whom. Left/right are from each team's own perspective, so offensive left meets defensive right.
OL_FACES = {
    '4-3': {'LT': 'RDE', 'LG': 'RDT', 'C': 'MLB', 'RG': 'LDT', 'RT': 'LDE'},
    '3-4': {'LT': 'RDE', 'LG': 'NT', 'C': 'NT', 'RG': 'NT', 'RT': 'LDE'},
}
DL_FACES = {'LDE': 'RT', 'RDE': 'LT', 'LDT': 'RG', 'RDT': 'LG', 'NT': 'C'}
WR_FACES = ['LCB', 'RCB', 'NB']


def _pct(s: pd.Series, higher_is_tougher: bool = True) -> pd.Series:
    s = pd.to_numeric(s, errors='coerce').replace([np.inf, -np.inf], np.nan)
    s = s if higher_is_tougher else -s
    return (s.rank() - 0.5) / s.count()       # centered percentile: mean 0.5, never exactly 0 or 1


def _num(df: pd.DataFrame, cols) -> pd.DataFrame:
    df = df.copy()
    for c in cols:
        df[c] = pd.to_numeric(df[c], errors='coerce').fillna(0) if c in df else 0.0
    return df


class WeekModel:
    """All season-to-date metrics as of the start of `week`."""

    def __init__(self, ts: pd.DataFrame, ps: pd.DataFrame, week: int, teams: list[str]):
        self.week = week
        self.teams = pd.Index(teams, name='team')
        ts = ts[ts['week'] < week]
        ps = ps[ps['week'] < week]
        self._team_metrics(ts, ps)
        self._player_metrics(ts, ps)

    # ---- unit level ------------------------------------------------------------------------
    def _team_metrics(self, ts: pd.DataFrame, ps: pd.DataFrame) -> None:
        idx = self.teams
        t = _num(ts, ['attempts', 'sacks_suffered', 'passing_epa', 'carries', 'rushing_epa', 'def_qb_hits'])
        t['dropbacks'] = t['attempts'] + t['sacks_suffered']
        cols = ['dropbacks', 'passing_epa', 'sacks_suffered', 'carries', 'rushing_epa']
        if len(t):
            off = t.groupby('team')[cols].sum().reindex(idx)
            alw = t.groupby('opponent_team')[cols].sum().reindex(idx)
            qbh = t.groupby('team')['def_qb_hits'].sum().reindex(idx)
            self.games = t.groupby('team')['week'].nunique().reindex(idx).fillna(0)
        else:
            off = alw = pd.DataFrame(np.nan, index=idx, columns=cols)
            qbh = pd.Series(np.nan, index=idx)
            self.games = pd.Series(0.0, index=idx)

        def per(df, num, den):
            return df[num] / df[den].where(df[den] > 0)

        # defense (what each team has allowed / forced)
        self.d_pass = _pct(per(alw, 'passing_epa', 'dropbacks'), higher_is_tougher=False)
        rush_rate = (alw['sacks_suffered'] + 0.5 * qbh) / alw['dropbacks'].where(alw['dropbacks'] > 0)
        self.d_rush_pass = _pct(rush_rate)
        self.d_run = _pct(per(alw, 'rushing_epa', 'carries'), higher_is_tougher=False)
        # offense (what each team has produced)
        self.o_pass = _pct(per(off, 'passing_epa', 'dropbacks'))
        self.o_pro = _pct(per(off, 'sacks_suffered', 'dropbacks'), higher_is_tougher=False)
        self.o_run = _pct(per(off, 'rushing_epa', 'carries'))

        # receiving by position group
        r = _num(ps[ps['position_group'].isin(['WR', 'TE', 'RB'])], ['receiving_epa', 'targets'])
        self.d_recv, self.o_recv = {}, {}
        for g in ('WR', 'TE', 'RB'):
            rg = r[r['position_group'] == g]
            if len(rg):
                a = rg.groupby('opponent_team')[['receiving_epa', 'targets']].sum().reindex(idx)
                o = rg.groupby('team')[['receiving_epa', 'targets']].sum().reindex(idx)
            else:
                a = o = pd.DataFrame(np.nan, index=idx, columns=['receiving_epa', 'targets'])
            self.d_recv[g] = _pct(per(a, 'receiving_epa', 'targets'), higher_is_tougher=False)
            self.o_recv[g] = _pct(per(o, 'receiving_epa', 'targets'))

    # ---- individual level ------------------------------------------------------------------
    def _player_metrics(self, ts: pd.DataFrame, ps: pd.DataFrame) -> None:
        self.indiv = pd.Series(dtype=float)
        if not len(ps):
            return
        p = _num(ps, ['def_sacks', 'def_qb_hits', 'def_tackles_for_loss', 'def_pass_defended', 'def_interceptions',
                      'def_tackles_solo', 'def_tackles_with_assist', 'passing_epa', 'rushing_epa', 'receiving_epa'])
        p['grp'] = p['position'].map(POS_TO_GRP)
        p = p[p['grp'].notna()]
        p['tkl'] = p['def_tackles_solo'] + p['def_tackles_with_assist']
        g = p.groupby('player_id').agg(
            team=('team', 'last'), grp=('grp', 'last'), apps=('week', 'nunique'),
            sacks=('def_sacks', 'sum'), qbh=('def_qb_hits', 'sum'), tfl=('def_tackles_for_loss', 'sum'),
            pd_=('def_pass_defended', 'sum'), ints=('def_interceptions', 'sum'), tkl=('tkl', 'sum'),
            pepa=('passing_epa', 'sum'), repa=('rushing_epa', 'sum'), crepa=('receiving_epa', 'sum'))
        tg = g['team'].map(self.games).fillna(1).clip(lower=1)
        score = pd.Series(0.0, index=g.index)
        m = g['grp']
        score[m == 'DL'] = (g.sacks + 0.5 * g.qbh + 0.5 * g.tfl)[m == 'DL']
        score[m == 'LB'] = (0.15 * g.tkl + g.tfl + g.sacks + 0.5 * g.pd_ + g.ints)[m == 'LB']
        score[m == 'CB'] = (g.pd_ + 2 * g.ints + 0.1 * g.tkl)[m == 'CB']
        score[m == 'S'] = (g.pd_ + 2 * g.ints + 0.1 * g.tkl + 0.5 * g.tfl)[m == 'S']
        score[m == 'QB'] = g.pepa[m == 'QB']
        score[m.isin(['WR', 'TE'])] = g.crepa[m.isin(['WR', 'TE'])]
        score[m == 'RB'] = (g.repa + g.crepa)[m == 'RB']
        g['score'] = score / tg
        elig = g['apps'] >= MIN_APPS
        out = pd.Series(np.nan, index=g.index)
        grp_rank = g[elig].groupby('grp')['score']
        out[elig] = (grp_rank.rank() - 0.5) / grp_rank.transform('count')
        self.indiv = out

    def _ind(self, pid) -> float:
        v = self.indiv.get(pid, np.nan) if len(self.indiv) else np.nan
        return 0.5 if pd.isna(v) else float(v)

    @staticmethod
    def _v(s: pd.Series, team: str) -> float:
        v = s.get(team, np.nan)
        return 0.5 if pd.isna(v) else float(v)

    # ---- one matchup -----------------------------------------------------------------------
    def rate(self, off_team: str, off: list[dict], def_team: str, dfn: list[dict]):
        """Ratings for `off_team`'s offense (facing `def_team`) and `def_team`'s defense (facing `off_team`).

        `off` / `dfn` are lineup entries: player_id, pos_abb, grp, sort_order, formation.
        Returns (offense_rows, defense_rows); each row has player_id, rating, team_part, indiv_part, faces.
        """
        rel = min(1.0, float(min(self.games.get(off_team, 0), self.games.get(def_team, 0))) / RELIABLE_AFTER)
        o_by, d_by = {}, {}
        for e in off:
            o_by.setdefault(e['pos_abb'], []).append(e)
        for e in dfn:
            d_by.setdefault(e['pos_abb'], []).append(e)
        form = '3-4' if any(e['pos_abb'] in ('NT', 'LILB', 'RILB') for e in dfn) else '4-3'

        def first(by, *abbs):
            for a in abbs:
                if by.get(a):
                    return by[a][0]
            return None

        def blend(team_part, indiv, weight=TEAM_WEIGHT):
            raw = team_part if indiv is None else weight * team_part + (1 - weight) * indiv
            val = 0.5 + (raw - 0.5) * rel
            return round(10 * (1.0 - min(1.0, max(0.0, val))), 1)    # 10 = easiest

        # --- offense, facing def_team's defense
        dv = lambda s: self._v(s, def_team)
        wrs = sorted([e for e in off if e['grp'] == 'WR'], key=lambda e: e['sort_order'])
        dl_ranked = sorted([e for e in dfn if e['grp'] == 'DL'], key=lambda e: -self._ind(e['player_id']))
        out_off = []
        for e in off:
            g, a = e['grp'], e['pos_abb']
            face = None
            if g == 'QB':
                team_part = 0.6 * dv(self.d_pass) + 0.4 * dv(self.d_rush_pass)
                face = dl_ranked[0] if dl_ranked else None
                top = dl_ranked[:2]
                indiv = float(np.mean([self._ind(x['player_id']) for x in top])) if top else None
            elif g == 'RB':
                team_part = dv(self.d_run)
                face = first(d_by, 'MLB', 'LILB', 'RILB', 'WLB', 'SLB')
                indiv = self._ind(face['player_id']) if face else None
            elif g == 'WR':
                team_part = dv(self.d_recv['WR'])
                i = wrs.index(e)
                face = first(d_by, WR_FACES[min(i, 2)], 'FS')
                indiv = self._ind(face['player_id']) if face else None
            elif g == 'TE':
                team_part = dv(self.d_recv['TE'])
                face = first(d_by, 'SS', 'SLB', 'FS')
                indiv = self._ind(face['player_id']) if face else None
            else:  # OL
                team_part = 0.5 * dv(self.d_rush_pass) + 0.5 * dv(self.d_run)
                face = first(d_by, OL_FACES[form].get(a, 'NT'), 'NT', 'MLB')
                indiv = self._ind(face['player_id']) if face else None
            out_off.append({'player_id': e['player_id'], 'rating': blend(team_part, indiv),
                            'team_part': round(team_part, 3), 'indiv_part': None if indiv is None else round(indiv, 3),
                            'faces': face['player_id'] if face else None})

        # --- defense, facing off_team's offense
        ov = lambda s: self._v(s, off_team)
        o_wrs = sorted([e for e in off if e['grp'] == 'WR'], key=lambda e: e['sort_order'])
        qb = first(o_by, 'QB')
        out_def = []
        for e in dfn:
            if not e.get('starter', True):
                continue
            a, g = e['pos_abb'], e['grp']
            face = None
            if g == 'DL':
                edge = a in ('LDE', 'RDE')
                w = 0.6 if edge else 0.4
                team_part = w * ov(self.o_pro) + (1 - w) * ov(self.o_run)
                face = first(o_by, DL_FACES.get(a, 'C'))
                indiv = None
            elif g == 'LB':
                if a in ('MLB', 'LILB', 'RILB'):
                    team_part = ov(self.o_run)
                    face = first(o_by, 'RB')
                else:
                    team_part = 0.5 * ov(self.o_recv['TE']) + 0.5 * ov(self.o_run)
                    face = first(o_by, 'TE')
                indiv = self._ind(face['player_id']) if face else None
            elif g == 'CB':
                team_part = ov(self.o_recv['WR'])
                i = WR_FACES.index(a) if a in WR_FACES else 0
                face = o_wrs[i] if i < len(o_wrs) else (o_wrs[-1] if o_wrs else None)
                indiv = self._ind(face['player_id']) if face else None
            else:  # S
                if a == 'SS':
                    team_part = 0.5 * ov(self.o_pass) + 0.5 * ov(self.o_recv['TE'])
                    face = first(o_by, 'TE')
                else:
                    team_part = ov(self.o_pass)
                    face = qb
                indiv = self._ind(face['player_id']) if face else None
            out_def.append({'player_id': e['player_id'], 'rating': blend(team_part, indiv, TEAM_WEIGHT if indiv is not None else 1.0),
                            'team_part': round(team_part, 3), 'indiv_part': None if indiv is None else round(indiv, 3),
                            'faces': face['player_id'] if face else None})
        return out_off, out_def
