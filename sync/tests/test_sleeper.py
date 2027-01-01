"""Unit and database tests for sync/sleeper.py: mapping Sleeper player ids to ours, refreshed at most once a day."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

import sleeper as SL

NOW = datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc)

RAW = {
    '4984': {'player_id': '4984', 'full_name': 'Josh Allen', 'first_name': 'Josh', 'last_name': 'Allen', 'position': 'QB',
             'team': 'BUF', 'gsis_id': ' 00-0034857', 'injury_status': None, 'fantasy_positions': ['QB']},
    '8150': {'player_id': '8150', 'first_name': 'Kyren', 'last_name': 'Williams', 'position': 'RB', 'team': 'LAR',
             'gsis_id': None, 'injury_status': 'Questionable'},
    '9999': {'player_id': '9999', 'full_name': 'Practice Squad', 'position': 'WR', 'team': None, 'gsis_id': 'junk'},
    'LAR': {'player_id': 'LAR', 'first_name': 'Los Angeles', 'last_name': 'Rams', 'position': 'DEF', 'team': 'LAR'},
    'JAX': {'player_id': 'JAX', 'first_name': 'Jacksonville', 'last_name': 'Jaguars', 'position': 'DEF', 'team': 'JAX'},
    '7000': {'player_id': '7000', 'full_name': 'Some Linebacker', 'position': 'LB', 'team': 'BUF', 'gsis_id': '00-0030000'},
    '7001': {'player_id': '7001', 'full_name': 'Fullback Guy', 'position': 'FB', 'team': 'SF', 'gsis_id': '00-0030001'},
}


def by_id(rows):
    return {r[0]: dict(zip(SL.COLS, r)) for r in rows}


def test_player_rows_normalise_ids_names_and_teams():
    rows = by_id(SL.player_rows(RAW))
    assert rows['4984'] == {'sleeper_id': '4984', 'gsis_id': '00-0034857', 'full_name': 'Josh Allen', 'position': 'QB',
                            'team': 'BUF', 'injury_status': None}
    k = rows['8150']
    assert k['full_name'] == 'Kyren Williams'            # built from first and last name
    assert k['team'] == 'LA'                             # Sleeper LAR is nflverse LA
    assert k['gsis_id'] is None and k['injury_status'] == 'Questionable'
    assert rows['9999']['gsis_id'] is None               # malformed ids are dropped, not stored
    assert rows['7001']['position'] == 'RB'              # fullbacks play RB in fantasy


def test_team_defenses_map_to_our_dst_ids():
    rows = by_id(SL.player_rows(RAW))
    assert rows['LAR']['gsis_id'] == 'DST:LA' and rows['LAR']['position'] == 'DEF' and rows['LAR']['full_name'] == 'LA D/ST'
    assert rows['JAX']['gsis_id'] == 'DST:JAX'


def test_only_fantasy_positions_are_kept():
    assert '7000' not in by_id(SL.player_rows(RAW))


def test_nflverse_rosters_fill_missing_ids():
    rows = by_id(SL.player_rows(RAW, roster_ids={'8150': '00-0037000', '4984': '00-9999999'}))
    assert rows['8150']['gsis_id'] == '00-0037000'
    assert rows['4984']['gsis_id'] == '00-0034857'       # Sleeper's own id wins when it has one


@pytest.mark.parametrize('code, ours', [('LAR', 'LA'), ('JAC', 'JAX'), ('WSH', 'WAS'), ('OAK', 'LV'), ('BUF', 'BUF'), (None, None), ('', None)])
def test_team_codes(code, ours):
    assert SL.team(code) == ours


@pytest.mark.parametrize('last, refresh', [(None, True), (NOW - timedelta(hours=30), True), (NOW - timedelta(hours=2), False)])
def test_refresh_at_most_once_a_day(last, refresh):
    assert SL.needs_refresh(last, NOW) is refresh


class FakeCursor:
    def __init__(self, last=None):
        self.last, self.sql = last, []

    def execute(self, sql, params=None):
        self.sql.append(sql)

    def fetchone(self):
        return (self.last,)


def test_refresh_skips_the_download_when_the_table_is_fresh():
    calls = []
    out = SL.refresh(FakeCursor(last=NOW - timedelta(hours=1)), fetch=lambda: calls.append(1) or RAW, now=NOW)
    assert calls == [] and out == {'sleeper_players': 'fresh'}


def test_a_failed_download_is_reported_not_raised():
    def boom():
        raise TimeoutError('slow')
    out = SL.refresh(FakeCursor(), fetch=boom, now=NOW)
    assert out['sleeper_players'].startswith('unavailable')


@pytest.mark.db
def test_refresh_writes_and_updates_the_table(conn):
    with conn.cursor() as cur:
        assert SL.refresh(cur, fetch=lambda: RAW, now=NOW) == {'sleeper_players': 6}
        cur.execute("select gsis_id, team from sleeper_players where sleeper_id = 'LAR'")
        assert cur.fetchone() == ('DST:LA', 'LA')
        changed = {**RAW, '4984': {**RAW['4984'], 'injury_status': 'Out'}}
        SL.refresh(cur, fetch=lambda: changed, now=NOW + timedelta(days=2))
        cur.execute("select injury_status from sleeper_players where sleeper_id = '4984'")
        assert cur.fetchone() == ('Out',)
        cur.execute('select count(*) from sleeper_players')
        assert cur.fetchone()[0] == 6


def test_roster_ids_from_nflverse_rosters():
    import pandas as pd
    ro = pd.DataFrame([{'sleeper_id': 8150.0, 'gsis_id': '00-0037000'}, {'sleeper_id': None, 'gsis_id': '00-0037001'},
                       {'sleeper_id': '4984', 'gsis_id': None}, {'sleeper_id': '77', 'gsis_id': '00-0037002'}])
    assert SL.roster_ids(ro) == {'8150': '00-0037000', '77': '00-0037002'}
    assert SL.roster_ids(pd.DataFrame()) == {}


def test_sync_runs_the_sleeper_refresh():
    import inspect
    import sync as S
    assert 'sleeper.refresh(cur' in inspect.getsource(S.main)
