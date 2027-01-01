"""Unit tests for the smaller models: ratings, lineups, availability, kickers and D/ST, tendency, usage."""
from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

import availability as A
import kdst as K
import lineups as L
import ratings as R
import tendency as T
import usage as U


# ---- lineups -------------------------------------------------------------------------------------
def depth_row(abb, slot, rank, pid, grp='3WR 1TE', name=None, espn=''):
    return {'pos_grp': grp, 'pos_abb': abb, 'pos_slot': slot, 'pos_rank': rank, 'gsis_id': pid,
            'espn_id': espn, 'player_name': name or pid}


def snapshot(extra=()):
    off = [depth_row('QB', 1, 1, 'qb1'), depth_row('QB', 1, 2, 'qb2'), depth_row('RB', 1, 1, 'rb1'),
           depth_row('WR', 1, 1, 'wr1'), depth_row('WR', 2, 2, 'wr2'), depth_row('WR', 8, 3, 'wr3'),
           depth_row('TE', 1, 1, 'te1')] + [depth_row(a, i, 1, a.lower()) for i, a in enumerate(['LT', 'LG', 'C', 'RG', 'RT'], 3)]
    dfn = [depth_row(a, i, 1, a.lower(), grp='Base 3-4 D') for i, a in enumerate(
        ['LDE', 'NT', 'RDE', 'SLB', 'LILB', 'RILB', 'WLB', 'LCB', 'RCB', 'FS', 'SS', 'NB'], 1)]
    return pd.DataFrame(off + dfn + list(extra))


def test_pick_lineup_takes_the_top_of_each_slot():
    off, dfn = L.pick_lineup(snapshot())
    assert [p['player_id'] for p in off if p['pos_abb'] == 'QB'] == ['qb1']
    assert sorted(p['sort_order'] for p in off if p['pos_abb'] == 'WR') == [1, 2, 3]
    assert len(off) == 11
    assert {p['formation'] for p in dfn} == {'3-4'}
    nickel = [p for p in dfn if p['pos_abb'] == 'NB']
    assert len(nickel) == 1 and nickel[0]['starter'] is False
    assert sum(p['starter'] for p in dfn) == 11


def test_a_player_listed_twice_is_used_once():
    two_way = [depth_row('TE', 1, 1, 'rb1')]                # RB1 also listed as the TE starter
    off, _ = L.pick_lineup(snapshot().pipe(lambda d: d[d['gsis_id'] != 'te1']).pipe(lambda d: pd.concat([d, pd.DataFrame(two_way)])))
    ids = [p['player_id'] for p in off]
    assert len(ids) == len(set(ids))


def test_espn_id_is_used_when_gsis_is_missing():
    s = snapshot()
    s.loc[s['gsis_id'] == 'rb1', ['gsis_id', 'espn_id']] = [None, '4242']
    off, _ = L.pick_lineup(s)
    assert 'espn:4242' in [p['player_id'] for p in off]


# ---- availability --------------------------------------------------------------------------------
def sched(weeks=(1, 2, 3)):
    return pd.DataFrame([{'week': w, 'home_team': 'BUF', 'away_team': 'CHI', 'home_score': 10} for w in weeks])


def inj(rows):
    cols = ['week', 'team', 'gsis_id', 'report_status', 'practice_status']
    return pd.DataFrame(rows, columns=cols)


def test_missed_last_game_with_no_report_yet_is_questionable():
    i = inj([(3, 'BUF', 'p1', 'Out', None)])
    assert A.carried_statuses(i, sched(), 4) == {'p1': 'Questionable'}


def test_missed_two_games_with_no_report_yet_is_out():
    i = inj([(2, 'BUF', 'p1', 'Out', None), (3, 'BUF', 'p1', 'Doubtful', None)])
    assert A.carried_statuses(i, sched(), 4) == {'p1': 'Out'}


@pytest.mark.parametrize('practice, expected', [('Full Participation in Practice', {}), ('Did Not Participate', {'p1': 'Questionable'}),
                                                ('Limited Participation', {'p1': 'Questionable'})])
def test_practice_report_decides_the_carried_status(practice, expected):
    i = inj([(3, 'BUF', 'p1', 'Out', None), (4, 'BUF', 'p1', None, practice)])
    assert A.carried_statuses(i, sched(), 4) == expected


def test_official_designation_wins_once_the_team_has_one():
    i = inj([(3, 'BUF', 'p1', 'Out', None), (4, 'BUF', 'p2', 'Questionable', 'Limited')])
    assert A.carried_statuses(i, sched(), 4) == {}


def test_sidelined_includes_reserve_lists_and_official_outs():
    i = inj([(4, 'BUF', 'p3', 'Out', 'DNP')])
    roster = {'p1': ('BUF', 'ACT'), 'p2': ('BUF', 'RES'), 'p3': ('BUF', 'ACT')}
    assert A.sidelined(i, sched(), 4, roster) == {'p2', 'p3'}
    assert A.carried_statuses(inj([]), sched(), 4) == {}


def test_lost_spot_needs_two_missed_games_and_no_starting_role():
    roster = {'p1': ('BUF', 'ACT'), 'p2': ('BUF', 'ACT'), 'p3': ('BUF', 'ACT')}
    played = {('p1', 1), ('p2', 1), ('p2', 2), ('p2', 3), ('p3', 1)}
    assert A.lost_spot(inj([]), sched(), 4, roster, played, starters={'p3'}) == {'p1'}


# ---- ratings -------------------------------------------------------------------------------------
TEAMS = ['BUF', 'CHI', 'MIA', 'NYJ']


def lineup_entries():
    off = [{'player_id': 'qb', 'pos_abb': 'QB', 'grp': 'QB', 'sort_order': 1}, {'player_id': 'rb', 'pos_abb': 'RB', 'grp': 'RB', 'sort_order': 1},
           {'player_id': 'wr1', 'pos_abb': 'WR', 'grp': 'WR', 'sort_order': 1}, {'player_id': 'wr2', 'pos_abb': 'WR', 'grp': 'WR', 'sort_order': 2},
           {'player_id': 'te', 'pos_abb': 'TE', 'grp': 'TE', 'sort_order': 1}, {'player_id': 'lt', 'pos_abb': 'LT', 'grp': 'OL', 'sort_order': 1}]
    dfn = [{'player_id': 'lde', 'pos_abb': 'LDE', 'grp': 'DL', 'sort_order': 1}, {'player_id': 'rde', 'pos_abb': 'RDE', 'grp': 'DL', 'sort_order': 1},
           {'player_id': 'mlb', 'pos_abb': 'MLB', 'grp': 'LB', 'sort_order': 1}, {'player_id': 'lcb', 'pos_abb': 'LCB', 'grp': 'CB', 'sort_order': 1},
           {'player_id': 'rcb', 'pos_abb': 'RCB', 'grp': 'CB', 'sort_order': 1}, {'player_id': 'ss', 'pos_abb': 'SS', 'grp': 'S', 'sort_order': 1},
           {'player_id': 'nb', 'pos_abb': 'NB', 'grp': 'CB', 'sort_order': 1, 'starter': False}]
    return off, dfn


TS_COLS = ['team', 'opponent_team', 'week', 'attempts', 'sacks_suffered', 'passing_epa', 'carries', 'rushing_epa', 'def_qb_hits']


def team_stats(weeks):
    rng = np.random.default_rng(7)
    rows = []
    for w in weeks:
        for i, t in enumerate(TEAMS):
            rows.append({'team': t, 'opponent_team': TEAMS[(i + 1) % 4], 'week': w, 'attempts': 33, 'sacks_suffered': 2 + i,
                         'passing_epa': rng.normal(i, 1), 'carries': 25, 'rushing_epa': rng.normal(-i, 1), 'def_qb_hits': 5})
    return pd.DataFrame(rows, columns=TS_COLS)


def player_stats(weeks):
    cols = ['player_id', 'team', 'opponent_team', 'position', 'position_group', 'week', 'receiving_epa', 'targets']
    return pd.DataFrame([], columns=cols) if not weeks else pd.DataFrame(
        [{'player_id': f'{t}-wr', 'team': t, 'opponent_team': TEAMS[(i + 1) % 4], 'position': 'WR', 'position_group': 'WR',
          'week': w, 'receiving_epa': i, 'targets': 8} for w in weeks for i, t in enumerate(TEAMS)])


def test_ratings_start_at_neutral_before_any_games():
    m = R.WeekModel(team_stats([]), player_stats([]), 1, TEAMS)
    off_l, def_l = lineup_entries()
    off, dfn = m.rate('BUF', off_l, 'CHI', def_l)
    assert {r['rating'] for r in off + dfn} == {5.0}


def test_ratings_stay_in_range_and_skip_the_nickel_corner():
    m = R.WeekModel(team_stats(range(1, 8)), player_stats(range(1, 8)), 8, TEAMS)
    off_l, def_l = lineup_entries()
    off, dfn = m.rate('BUF', off_l, 'CHI', def_l)
    assert len(off) == len(off_l)
    assert 'nb' not in {r['player_id'] for r in dfn}
    for r in off + dfn:
        assert 0.0 <= r['rating'] <= 10.0
    by = {r['player_id']: r for r in off}
    assert by['wr1']['faces'] == 'lcb' and by['wr2']['faces'] == 'rcb'
    assert by['rb']['faces'] == 'mlb'


def test_a_weaker_pass_defense_gives_the_quarterback_a_higher_rating():
    # Each team's opponent is the next team in TEAMS, and passing EPA rises with the team's index, so BUF's defense
    # (facing NYJ) has allowed the most and CHI's (facing BUF) the least. 10 = easiest matchup.
    m = R.WeekModel(team_stats(range(1, 8)), player_stats(range(1, 8)), 8, TEAMS)
    off_l, def_l = lineup_entries()
    vs_weak = {r['player_id']: r['rating'] for r in m.rate('CHI', off_l, 'BUF', def_l)[0]}
    vs_strong = {r['player_id']: r['rating'] for r in m.rate('BUF', off_l, 'CHI', def_l)[0]}
    assert vs_weak['qb'] > 5.0 > vs_strong['qb']


def test_only_earlier_weeks_shape_a_rating():
    a = R.WeekModel(team_stats(range(1, 8)), player_stats(range(1, 8)), 5, TEAMS)
    b = R.WeekModel(team_stats(range(1, 5)), player_stats(range(1, 5)), 5, TEAMS)
    off_l, def_l = lineup_entries()
    assert a.rate('BUF', off_l, 'CHI', def_l) == b.rate('BUF', off_l, 'CHI', def_l)


def test_percentile_is_centered_and_never_hits_the_ends():
    p = R._pct(pd.Series([1, 2, 3, 4]))
    assert p.min() > 0 and p.max() < 1 and p.mean() == pytest.approx(0.5)
    assert R._pct(pd.Series([1, 2]), higher_is_tougher=False).iloc[0] > 0.5


# ---- kickers and D/ST ----------------------------------------------------------------------------
@pytest.mark.parametrize('pts, value', [(0, 10), (1, 7), (6, 7), (7, 4), (13, 4), (14, 1), (20, 1), (21, 0), (27, 0), (28, -1), (34, -1), (35, -4), (60, -4)])
def test_points_allowed_scoring_bands(pts, value):
    assert K._allowed_points(pts) == value


def test_kicker_points_by_distance_less_misses():
    df = pd.DataFrame([{'fg_made_20_29': 1, 'fg_made_40_49': 1, 'fg_made_50_59': 1, 'fg_missed': 1, 'pat_made': 3}])
    out = K.kicker_points(df).iloc[0]
    assert out['fg'] == 3 + 4 + 5 - 1 and out['pat'] == 3


def test_implied_defaults_to_a_league_average_game():
    row = pd.DataFrame([{'spread_line': None, 'total_line': None}]).iloc[0]
    assert K._implied(row) == (22.5, 22.5)
    row = pd.DataFrame([{'spread_line': 3.0, 'total_line': 47.0}]).iloc[0]
    assert K._implied(row) == (25.0, 22.0)


def test_kdst_projects_a_dst_for_each_team_and_skips_an_out_kicker(week7_game):
    ps = pd.DataFrame([{'player_id': 'k1', 'player_display_name': 'Kick', 'position': 'K', 'team': 'BUF', 'season': 2026, 'week': 3}])
    empty = pd.DataFrame(columns=['season', 'week', 'tix', 'team', 'opponent_team', 'k_pts', 'sacks', 'sacked', 'give'])
    rows = K.project(empty, ps, 2026, 7, week7_game)
    assert {r['player_id'] for r in rows} == {'k1', 'DST:BUF', 'DST:CHI'}
    for r in rows:
        assert r['floor_ppr'] <= r['proj_ppr'] <= r['ceil_ppr']
    assert 'k1' not in {r['player_id'] for r in K.project(empty, ps, 2026, 7, week7_game, injuries={'k1': 'Out'})}


# ---- tendency ------------------------------------------------------------------------------------
def test_tendency_shrinks_hard_toward_zero():
    rng = np.random.default_rng(1)
    rows = [{'t': 202600 + w, 'pid': f'p{i}', 'grp': 'WR', 'proj': p, 'actual': p + rng.normal(0, 3)}
            for w in range(1, 9) for i, p in enumerate(np.linspace(5, 20, 20))]
    rows += [{'t': 202600 + w, 'pid': 'boom', 'grp': 'WR', 'proj': 10.0, 'actual': 20.0} for w in range(1, 9)]
    adj = T.adjustments(pd.DataFrame(rows))
    assert 0 < adj['boom'] < 2          # beat by ~10 every week, but only about 11% carries over
    assert abs(np.mean([v for k, v in adj.items() if k != 'boom'])) < 0.5


def test_tendency_ignores_small_projections_and_thin_positions():
    assert T.adjustments(pd.DataFrame([{'t': 1, 'pid': 'a', 'grp': 'WR', 'proj': 2.0, 'actual': 9.0}])) == {}
    assert T.adjustments(pd.DataFrame([{'t': 1, 'pid': 'a', 'grp': 'TE', 'proj': 9.0, 'actual': 9.0}])) == {}


def test_previous_week_wraps_into_last_season():
    gen = T._previous(2026, 2)
    assert [next(gen) for _ in range(3)] == [(2026, 1), (2025, 18), (2025, 17)]


# ---- usage ---------------------------------------------------------------------------------------
def test_usage_points_are_capped_and_missing_features_count_as_average():
    u = U.Usage.__new__(U.Usage)
    assert u.points('RB', {}) == 0.0
    assert u.points('QB', {'last_snap': 1.0}) == 0.0
    assert u.points('RB', {'last_snap': 100.0}) == U.CAP
    assert u.points('RB', {'last_snap': -100.0}) == -U.CAP
    mean = U.WEIGHTS['WR']['role'][1]
    assert u.points('WR', {'role': mean}) == pytest.approx(0.0)


def test_usage_apply_recomputes_the_band_and_never_goes_negative():
    u = U.Usage.__new__(U.Usage)
    u.features = lambda *a: {'last_snap': -100.0}
    rows = [{'grp': 'RB', 'player_id': 'p', 'proj_ppr': 1.0, 'floor_ppr': 0, 'ceil_ppr': 3, 'drivers': {}},
            {'grp': 'QB', 'player_id': 'q', 'proj_ppr': 15.0, 'floor_ppr': 9, 'ceil_ppr': 21, 'drivers': {}}]
    u.apply(rows, 2026, 7)
    assert rows[0]['proj_ppr'] == 0.0 and rows[0]['floor_ppr'] == 0.0 < rows[0]['ceil_ppr']
    assert rows[0]['drivers']['usage_pts'] == -1.0
    assert rows[1]['proj_ppr'] == 15.0 and 'usage_pts' not in rows[1]['drivers']     # QBs untouched
