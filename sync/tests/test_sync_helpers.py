"""Unit tests for sync.py's row builders and env.py, plus database integration tests for the upsert path."""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone

import numpy as np
import pandas as pd
import pytest

import env
import sync as S


# ---- value cleaning ------------------------------------------------------------------------------
@pytest.mark.parametrize('value, expected', [(None, None), (float('nan'), None), (np.float64('nan'), None), (pd.NaT, None),
                                             (np.int64(5), 5), (np.float32(1.5), 1.5), ('x', 'x'), (pd.NA, None)])
def test_clean_turns_pandas_values_into_plain_python(value, expected):
    out = S.clean(value)
    assert out == expected and (expected is None or type(out) is type(expected))


def test_number_helpers():
    assert S.fnum('3.5') == 3.5 and S.fnum(None) is None
    assert S.inum(-110.4) == -110 and S.inum(np.nan) is None


@pytest.mark.parametrize('full, last', [('Josh Allen', 'Allen'), ('Odell Beckham Jr.', 'Beckham Jr.'), ('Marvin Harrison Jr', 'Harrison Jr'),
                                        ('Pele', 'Pele'), (None, '?'), ('Kenneth Walker III', 'Walker III')])
def test_split_name_keeps_suffixes(full, last):
    assert S.split_name(full) == last


def test_photo_url_fills_the_nfl_placeholder_and_forces_https():
    assert S.photo_url('http://static.www.nfl.com/image/{formatInstructions}/league/x') == 'https://static.www.nfl.com/image/f_auto,q_auto/league/x'
    assert S.photo_url('javascript:alert(1)') is None
    assert S.photo_url(None) is None


# ---- rows ----------------------------------------------------------------------------------------
def schedule(**over):
    row = {'game_id': '2026_10_JAX_TEN', 'season': 2026, 'week': 10, 'game_type': 'REG', 'gameday': '2026-11-15', 'gametime': '20:20',
           'away_team': 'JAX', 'home_team': 'TEN', 'away_score': np.nan, 'home_score': np.nan, 'stadium': 'Nissan', 'espn': 401772900.0,
           'spread_line': -2.5, 'total_line': 41.5, 'home_moneyline': 120.0, 'away_moneyline': -140.0, 'roof': 'outdoors', 'temp': np.nan, 'wind': 8.0}
    row.update(over)
    return pd.DataFrame([row])


def test_game_rows_convert_eastern_kickoff_to_utc_and_clean_ids():
    r = dict(zip(S.GAME_COLS, S.game_rows(schedule())[0]))
    assert r['kickoff'] == datetime(2026, 11, 16, 1, 20, tzinfo=timezone.utc)   # 8:20 PM EST
    assert r['espn_id'] == '401772900'
    assert r['away_score'] is None and r['temp'] is None and r['wind'] == 8
    assert r['away_moneyline'] == -140


def test_game_rows_default_to_1pm_when_time_is_missing_and_handle_dst():
    r = dict(zip(S.GAME_COLS, S.game_rows(schedule(gameday='2026-09-13', gametime=None))[0]))
    assert r['kickoff'] == datetime(2026, 9, 13, 17, 0, tzinfo=timezone.utc)     # 1 PM EDT


def test_team_rows_only_keep_teams_on_the_schedule_and_derive_the_city():
    teams = pd.DataFrame([{'team_abbr': 'TEN', 'team_name': 'Tennessee Titans', 'team_nick': 'Titans', 'team_conf': 'AFC',
                           'team_division': 'AFC South', 'team_color': '#0C2340', 'team_color2': '#4B92DB'},
                          {'team_abbr': 'OAK', 'team_name': 'Oakland Raiders', 'team_nick': 'Raiders', 'team_conf': 'AFC',
                           'team_division': 'AFC West', 'team_color': '#000', 'team_color2': '#A5ACAF'}])
    rows = S.team_rows(teams, schedule())
    assert [r[0] for r in rows] == ['TEN'] and rows[0][3] == 'Tennessee'


def test_injury_rows_drop_unlisted_players_and_keep_the_last_entry():
    df = pd.DataFrame([
        {'season': 2026, 'week': 9, 'gsis_id': 'p1', 'team': 'TEN', 'report_status': 'Questionable', 'report_primary_injury': 'Ankle'},
        {'season': 2026, 'week': 9, 'gsis_id': 'p1', 'team': 'TEN', 'report_status': 'Out', 'report_primary_injury': 'Ankle'},
        {'season': 2026, 'week': 9, 'gsis_id': None, 'team': 'TEN', 'report_status': 'Out', 'report_primary_injury': None},
        {'season': 2026, 'week': 9, 'gsis_id': 'p2', 'team': 'TEN', 'report_status': None, 'report_primary_injury': None},
    ])
    assert S.injury_rows(df) == [(2026, 9, 'p1', 'TEN', 'Out', 'Ankle')]
    assert S.injury_rows(pd.DataFrame()) == []


def test_stat_dict_shapes_by_group_and_rounds():
    r = {'completions': 20, 'attempts': 30, 'passing_yards': 250.0, 'passing_tds': 2, 'passing_interceptions': None,
         'sacks_suffered': 1, 'rushing_yards': 12.0, 'fantasy_points_ppr': 21.84, 'offense_snaps': 60, 'offense_pct': 0.97}
    s = S.stat_dict('QB', r, 2, 100)
    assert s['pyd'] == 250 and isinstance(s['pyd'], int)
    assert s['int'] == 0 and s['ppr'] == 21.8 and s['snap_pct'] == 97
    assert 'ay' not in s
    ol = S.stat_dict('OL', {'offense_snaps': 70, 'offense_pct': 1.0}, 3, 120)
    assert ol == {'snaps': 70, 'snap_pct': 100, 'tm_sk': 3, 'tm_ryd': 120}
    json.dumps(S.stat_dict('CB', {}, 0, 0))                   # always serializable


def test_latest_rosters_uses_each_players_last_week():
    ro = pd.DataFrame([{'gsis_id': 'p1', 'week': 1, 'team': 'TEN', 'status': 'ACT'},
                       {'gsis_id': 'p1', 'week': 5, 'team': 'JAX', 'status': 'RES'}, {'gsis_id': None, 'week': 5, 'team': 'JAX', 'status': 'ACT'}])
    assert S.latest_rosters(ro) == {'p1': ('JAX', 'RES')}


# ---- env -----------------------------------------------------------------------------------------
def test_load_env_reads_quotes_and_never_overrides_real_variables(tmp_path, monkeypatch):
    f = tmp_path / '.env'
    f.write_text('# comment\nexport MB_A="quoted value"\nMB_B=\'single\'\nMB_C=keep\nbroken line\nMB_D=a=b\n', encoding='utf-8')
    monkeypatch.setenv('MB_C', 'from-shell')
    for k in ('MB_A', 'MB_B', 'MB_D'):
        monkeypatch.delenv(k, raising=False)
    env.load_env(f)
    assert os.environ['MB_A'] == 'quoted value' and os.environ['MB_B'] == 'single'
    assert os.environ['MB_C'] == 'from-shell' and os.environ['MB_D'] == 'a=b'
    env.load_env(tmp_path / 'missing.env')                   # no file is fine


# ---- database (integration) ----------------------------------------------------------------------
@pytest.mark.db
def test_schema_applies_twice_without_error(conn):
    with conn.cursor() as cur:
        cur.execute(S.ROOT.joinpath('db', 'schema.sql').read_text())
        cur.execute("select count(*) from information_schema.tables where table_schema = 'public'")
        assert cur.fetchone()[0] == 10          # nine data tables plus schema_migrations


@pytest.mark.db
def test_upsert_inserts_then_updates_in_place(conn):
    team = ('TEN', 'Tennessee Titans', 'Titans', 'Tennessee', 'AFC', 'AFC South', '#0C2340', '#4B92DB')
    cols = ['abbr', 'name', 'nick', 'city', 'conf', 'division', 'color', 'color2']
    with conn.cursor() as cur:
        assert S.upsert(cur, 'teams', cols, [team, ('JAX', 'Jacksonville Jaguars', 'Jaguars', 'Jacksonville', 'AFC', 'AFC South', '#006778', '#D7A22A')], ['abbr']) == 2
        S.upsert(cur, 'teams', cols, [team[:6] + ('#FFFFFF', None)], ['abbr'])
        cur.execute("select color, color2 from teams where abbr = 'TEN'")
        assert cur.fetchone() == ('#FFFFFF', None)
        cur.execute('select count(*) from teams')
        assert cur.fetchone()[0] == 2
        assert S.upsert(cur, 'teams', cols, [], ['abbr']) == 0


@pytest.mark.db
def test_game_rows_round_trip_through_postgres(conn):
    with conn.cursor() as cur:
        for abbr in ('JAX', 'TEN'):
            cur.execute("insert into teams (abbr, name, nick, city) values (%s, %s, %s, %s)", (abbr, abbr, abbr, abbr))
        S.upsert(cur, 'games', S.GAME_COLS, S.game_rows(schedule()), ['game_id'])
        S.upsert(cur, 'games', S.GAME_COLS, S.game_rows(schedule(away_score=17.0, home_score=20.0)), ['game_id'])
        cur.execute('select away_score, home_score, spread_line, kickoff from games')
        away, home, spread, kick = cur.fetchone()
        assert (away, home, float(spread)) == (17, 20, -2.5)
        assert kick == datetime(2026, 11, 16, 1, 20, tzinfo=timezone.utc)


@pytest.mark.db
def test_rating_check_constraint_rejects_out_of_range_values(conn):
    import psycopg2
    with conn.cursor() as cur:
        for abbr in ('JAX', 'TEN'):
            cur.execute("insert into teams (abbr, name, nick, city) values (%s, %s, %s, %s)", (abbr, abbr, abbr, abbr))
        S.upsert(cur, 'games', S.GAME_COLS, S.game_rows(schedule()), ['game_id'])
        with pytest.raises(psycopg2.errors.CheckViolation):
            cur.execute("insert into ratings values ('2026_10_JAX_TEN', 'TEN', 'off', 'p1', 10.5, 0, 0, null)")
        with pytest.raises(psycopg2.errors.CheckViolation):
            cur.execute("insert into lineups values ('2026_10_JAX_TEN', 'TEN', 'special', 'K', 1, 'K', null, 1, true, 'p1')")


@pytest.mark.db
def test_rating_scale_migration_flips_stored_ratings_once(conn):
    """Ratings used to mean 10 = hardest. The schema flips data saved under the old scale exactly once."""
    with conn.cursor() as cur:
        for abbr in ('JAX', 'TEN'):
            cur.execute("insert into teams (abbr, name, nick, city) values (%s, %s, %s, %s)", (abbr, abbr, abbr, abbr))
        S.upsert(cur, 'games', S.GAME_COLS, S.game_rows(schedule()), ['game_id'])
        cur.execute("delete from schema_migrations")                       # pretend this database predates the change
        cur.execute("insert into ratings values ('2026_10_JAX_TEN', 'TEN', 'off', 'p1', 8.0, 0, 0, null)")
        cur.execute("""insert into projections values ('2026_10_JAX_TEN', 'p1', 'TEN', 'WR', 12, 6, 18, '{}',
                       '{"rating": 7.5, "base": 11}', 'high', null), ('2026_10_JAX_TEN', 'p2', 'TEN', 'K', 8, 4, 12, '{}',
                       '{"rating": null}', 'high', null)""")
        schema = S.ROOT.joinpath('db', 'schema.sql').read_text()
        for _ in range(3):                                                  # the sync applies it on every run
            cur.execute(schema)
        cur.execute("select rating::float from ratings")
        assert cur.fetchone()[0] == 2.0
        cur.execute("select drivers from projections order by player_id")
        rows = [r[0] for r in cur.fetchall()]
        assert rows[0] == {'rating': 2.5, 'base': 11}
        assert rows[1] == {'rating': None}
