"""Unit tests for sync/projections.py: scoring, market math, and the week projection's invariants."""
from __future__ import annotations

import pandas as pd
import pytest

import projections as P
from conftest import player_week, team_history


# ---- scoring and market math ---------------------------------------------------------------------
def test_ppr_points_standard_scoring():
    line = {'pyd': 300, 'ptd': 2, 'int': 1, 'ryd': 20, 'rtd': 1, 'rec': 5, 'recyd': 50, 'rectd': 1, 'fl': 1}
    # 12 + 8 - 2 + 0.1*(20+50) + 6*2 + 5 - 2 = 40
    assert P.ppr_points(line) == pytest.approx(40.0)
    assert P.ppr_points({}) == 0


def test_implied_points_split_the_total_by_the_spread():
    assert P.implied_points(3.0, 45.0) == (24.0, 21.0)       # positive spread = home favored
    assert P.implied_points(-7.0, 41.0) == (17.0, 24.0)
    assert P.implied_points(None, 45.0) == (None, None)
    assert P.implied_points(float('nan'), 45.0) == (None, None)


# 10 is the easiest matchup (best for the player), 0 the hardest
@pytest.mark.parametrize('rating, yd, td', [(None, 1.0, 1.0), (5.0, 1.0, 1.0), (10.0, 1.06, 1.048), (0.0, 0.94, 0.952)])
def test_matchup_factors_are_symmetric_around_neutral(rating, yd, td):
    assert P._matchup_factors('WR', rating) == pytest.approx((yd, td))


def test_team_volume_respects_pass_rate_and_points_bounds():
    base = {'plays': 64, 'pass_rate': 0.6, 'att_per_db': 0.92, 'tgt_per_att': 0.95, 'spread_for': 0, 'total': 44, 'implied': 22}
    huge = P._team_volume(base, spread_for=-30, total=200, implied=200, market=True)
    assert huge['pass_rate'] == P.PASS_RATE_BOUNDS[1]
    assert huge['pts'] == P.PTS_FACTOR_BOUNDS[1]
    tiny = P._team_volume(base, spread_for=30, total=21, implied=1, market=True)
    assert tiny['pass_rate'] >= P.PASS_RATE_BOUNDS[0]
    assert tiny['pts'] == P.PTS_FACTOR_BOUNDS[0]
    neutral = P._team_volume(base, None, None, None, market=False)
    assert neutral['pass_rate'] == 0.6 and neutral['pts'] == 1.0
    assert neutral['car'] == pytest.approx(64 * 0.4)


def test_team_lines_gives_each_side_its_own_spread(sched_hist):
    lines = P.team_lines(sched_hist)
    wk1 = lines[lines['week'] == 1].set_index('team')
    assert wk1.loc['BUF', 'spread_for'] == 3.0 and wk1.loc['CHI', 'spread_for'] == -3.0
    assert wk1.loc['BUF', 'implied'] == 24.0 and wk1.loc['CHI', 'implied'] == 21.0
    assert len(lines) == 2 * len(sched_hist)


def test_prep_history_keeps_regular_season_skill_players_only():
    rows = team_history('BUF', weeks=[1])
    rows.append({**player_week('K1', 'Kicker', 'SPEC', 'BUF', 2026, 1), 'position_group': 'SPEC'})
    rows.append({**player_week('X', 'Playoff', 'WR', 'BUF', 2026, 19), 'season_type': 'POST'})
    h = P.prep_history(pd.DataFrame(rows))
    assert set(h['grp']) == {'QB', 'RB', 'WR', 'TE'}
    assert 'K1' not in set(h['player_id']) and 'X' not in set(h['player_id'])
    assert (h['tix'] == 202601).all()


# ---- one week ------------------------------------------------------------------------------------
@pytest.fixture
def ctx(ps_hist, sched_hist):
    return P.Context(ps_hist, sched_hist)


def project(ctx, games, injuries=None, **kw):
    return P.project_week(ctx, 2026, 7, games, injuries or {}, {}, **kw)


def by_id(rows):
    return {r['player_id']: r for r in rows}


def test_every_projection_has_a_sane_range_and_shape(ctx, week7_game):
    rows = project(ctx, week7_game)
    assert rows, 'expected projections for both teams'
    assert {r['team'] for r in rows} == {'BUF', 'CHI'}
    for r in rows:
        assert 0 <= r['floor_ppr'] <= r['proj_ppr'] <= r['ceil_ppr']
        assert r['proj_ppr'] >= P.MIN_PROJECTION
        assert r['confidence'] in {'high', 'medium', 'low'}
        assert set(r['proj']) >= {'pyd', 'ptd', 'car', 'ryd', 'tgt', 'rec', 'recyd'}
        assert P.ppr_points(r['proj']) == pytest.approx(r['proj_ppr'], abs=0.1)   # stat line is rounded to 2 dp


def test_only_one_quarterback_per_team_gets_the_passing_volume(ctx, ps_hist, sched_hist, week7_game):
    extra = [player_week('BUF-QB2', 'Backup', 'QB', 'BUF', 2026, w, attempts=2, completions=1, passing_yards=8) for w in range(1, 7)]
    c = P.Context(pd.concat([ps_hist, pd.DataFrame(extra)]), sched_hist)
    rows = by_id(project(c, week7_game))
    assert rows['BUF-QB1']['proj']['att'] > 25
    assert 'BUF-QB2' not in rows or rows['BUF-QB2']['proj']['att'] == 0


def test_depth_chart_quarterback_overrides_the_recent_leader(ps_hist, sched_hist, week7_game):
    extra = [player_week('BUF-QB2', 'Backup', 'QB', 'BUF', 2026, w, attempts=2) for w in range(1, 7)]
    c = P.Context(pd.concat([ps_hist, pd.DataFrame(extra)]), sched_hist)
    rows = by_id(project(c, week7_game, lineup_qb={'2026_07_CHI_BUF|BUF': 'BUF-QB2'}))
    assert rows['BUF-QB2']['proj']['att'] > 25
    assert 'BUF-QB1' not in rows or rows['BUF-QB1']['proj']['att'] == 0


def test_out_players_are_dropped_and_their_targets_go_to_teammates(ctx, week7_game):
    healthy = by_id(project(ctx, week7_game))
    hurt = by_id(project(ctx, week7_game, {'BUF-WR1': 'Out'}))
    assert 'BUF-WR1' not in hurt
    assert hurt['BUF-WR2']['proj']['tgt'] > healthy['BUF-WR2']['proj']['tgt']
    assert hurt['CHI-WR1']['proj_ppr'] == pytest.approx(healthy['CHI-WR1']['proj_ppr'])   # other team untouched


@pytest.mark.parametrize('status, factor', [('Questionable', P.AVAILABILITY['questionable']), ('Doubtful', P.AVAILABILITY['doubtful'])])
def test_injury_designations_discount_the_projection(ctx, week7_game, status, factor):
    healthy = by_id(project(ctx, week7_game))['CHI-RB1']['proj_ppr']
    listed = by_id(project(ctx, week7_game, {'CHI-RB1': status}))['CHI-RB1']
    assert listed['proj_ppr'] == pytest.approx(healthy * factor, rel=1e-6)
    assert listed['status'] == status.lower()
    assert listed['confidence'] != 'high'


def test_favorite_runs_more_and_the_market_driver_reports_it(ctx, week7_game):
    rows = by_id(project(ctx, week7_game))
    assert rows['BUF-RB1']['drivers']['pass_rate'] < rows['CHI-RB1']['drivers']['pass_rate']   # BUF -6.5
    off = by_id(project(ctx, week7_game, market=False))
    assert all(r['drivers']['market_pct'] == 0.0 for r in off.values())


def test_matchup_rating_moves_the_projection_the_right_way(ctx, week7_game):
    neutral = by_id(project(ctx, week7_game))['BUF-WR1']['proj_ppr']
    hard = by_id(P.project_week(ctx, 2026, 7, week7_game, {}, {('2026_07_CHI_BUF', 'BUF-WR1'): 0.0}))['BUF-WR1']
    easy = by_id(P.project_week(ctx, 2026, 7, week7_game, {}, {('2026_07_CHI_BUF', 'BUF-WR1'): 10.0}))['BUF-WR1']
    assert hard['proj_ppr'] < neutral < easy['proj_ppr']
    assert hard['drivers']['rating'] == 0.0 and hard['drivers']['matchup_pct'] < 0
    assert easy['drivers']['matchup_pct'] > 0


def test_rosters_filter_out_inactive_and_traded_players(ctx, week7_game):
    rosters = {pid: ('BUF', 'ACT') for pid in ['BUF-QB1', 'BUF-RB1', 'BUF-WR1', 'BUF-TE1']}
    rosters['BUF-WR2'] = ('BUF', 'RES')                  # injured reserve
    rows = by_id(project(ctx, week7_game, rosters=rosters))
    assert 'BUF-WR2' not in rows
    assert not any(r['team'] == 'CHI' for r in rows.values())   # no CHI player on the given roster


def test_future_games_never_leak_into_a_projection(ps_hist, sched_hist, week7_game):
    before = by_id(P.project_week(P.Context(ps_hist, sched_hist), 2026, 7, week7_game, {}, {}))
    future = pd.DataFrame(team_history('BUF', weeks=[7, 8]))
    future['receiving_yards'] = 400
    after = by_id(P.project_week(P.Context(pd.concat([ps_hist, future]), sched_hist), 2026, 7, week7_game, {}, {}))
    for pid, r in before.items():
        assert after[pid]['proj_ppr'] == pytest.approx(r['proj_ppr'])


def test_tendency_shifts_points_but_not_the_stat_line(ctx, week7_game):
    base = by_id(project(ctx, week7_game))['BUF-WR1']
    moved = by_id(project(ctx, week7_game, tendency={'BUF-WR1': 1.5}))['BUF-WR1']
    assert moved['proj_ppr'] == pytest.approx(base['proj_ppr'] + 1.5)
    assert moved['proj'] == base['proj']
    assert moved['drivers']['tendency_pts'] == pytest.approx(1.5)


def test_no_more_than_max_per_team(sched_hist, week7_game):
    rows = team_history('BUF')                                 # a normal offense, plus a crowded receiver room
    for i in range(P.MAX_PER_TEAM + 6):
        rows += [player_week(f'BUF-W{i}', f'W{i}', 'WR', 'BUF', 2026, w, targets=4, receptions=3, receiving_yards=40)
                 for w in range(1, 7)]
    out = P.project_week(P.Context(pd.DataFrame(rows), sched_hist), 2026, 7, week7_game, {}, {})
    assert sum(r['team'] == 'BUF' for r in out) <= P.MAX_PER_TEAM


def test_empty_history_projects_nothing(sched_hist, week7_game):
    empty = pd.DataFrame(team_history('BUF', weeks=[9]))      # only after the target week
    assert P.project_week(P.Context(empty, sched_hist), 2026, 7, week7_game, {}, {}) == []
