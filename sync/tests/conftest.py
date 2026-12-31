"""Shared fixtures for the sync tests.

Unit tests build small synthetic nflverse-shaped frames, so they never touch the network.
Tests marked `db` need a throwaway Postgres in DATABASE_URL_TEST and are skipped without one.
"""
from __future__ import annotations

import os
from pathlib import Path

import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = ROOT / 'db' / 'schema.sql'


# ---- synthetic history ---------------------------------------------------------------------------
def player_week(pid, name, grp, team, season, week, **stats):
    """One nflverse player_stats row. Unspecified numeric columns are 0."""
    base = {
        'player_id': pid, 'player_display_name': name, 'position_group': grp, 'position': grp,
        'team': team, 'season': season, 'week': week, 'season_type': 'REG',
        'attempts': 0, 'completions': 0, 'passing_yards': 0, 'passing_tds': 0, 'passing_interceptions': 0,
        'sacks_suffered': 0, 'carries': 0, 'rushing_yards': 0, 'rushing_tds': 0, 'targets': 0, 'receptions': 0,
        'receiving_yards': 0, 'receiving_tds': 0, 'sack_fumbles_lost': 0, 'rushing_fumbles_lost': 0,
        'receiving_fumbles_lost': 0, 'fantasy_points_ppr': 0.0,
    }
    base.update(stats)
    return base


def team_history(team, season=2026, weeks=range(1, 7), qb='QB1', wr='WR1', wr2='WR2', rb='RB1', te='TE1'):
    rows = []
    for w in weeks:
        rows += [
            player_week(f'{team}-{qb}', f'{team} Quarterback', 'QB', team, season, w, attempts=34, completions=22,
                        passing_yards=250, passing_tds=2, passing_interceptions=1, sacks_suffered=2, carries=3,
                        rushing_yards=12, fantasy_points_ppr=19.2),
            player_week(f'{team}-{rb}', f'{team} Runner', 'RB', team, season, w, carries=18, rushing_yards=80,
                        rushing_tds=1, targets=4, receptions=3, receiving_yards=20, fantasy_points_ppr=19.0),
            player_week(f'{team}-{wr}', f'{team} Receiver', 'WR', team, season, w, targets=10, receptions=7,
                        receiving_yards=95, receiving_tds=1, fantasy_points_ppr=22.5),
            player_week(f'{team}-{wr2}', f'{team} Second', 'WR', team, season, w, targets=6, receptions=4,
                        receiving_yards=50, fantasy_points_ppr=9.0),
            player_week(f'{team}-{te}', f'{team} Tight End', 'TE', team, season, w, targets=5, receptions=4,
                        receiving_yards=40, fantasy_points_ppr=8.0),
        ]
    return rows


@pytest.fixture
def ps_hist():
    return pd.DataFrame(team_history('BUF') + team_history('CHI'))


@pytest.fixture
def sched_hist():
    rows = []
    for w in range(1, 7):
        rows.append({'game_id': f'2026_{w:02d}_CHI_BUF', 'season': 2026, 'week': w, 'home_team': 'BUF', 'away_team': 'CHI',
                     'spread_line': 3.0, 'total_line': 45.0, 'home_score': 24, 'away_score': 20})
    return pd.DataFrame(rows)


@pytest.fixture
def week7_game():
    return pd.DataFrame([{'game_id': '2026_07_CHI_BUF', 'season': 2026, 'week': 7, 'home_team': 'BUF',
                          'away_team': 'CHI', 'spread_line': 6.5, 'total_line': 48.5, 'home_score': None,
                          'away_score': None, 'roof': 'outdoors'}])


# ---- database ------------------------------------------------------------------------------------
@pytest.fixture
def db_url():
    url = os.environ.get('DATABASE_URL_TEST')
    if not url:
        pytest.skip('DATABASE_URL_TEST is not set (needs a throwaway Postgres)')
    return url


@pytest.fixture
def conn(db_url):
    import psycopg2
    c = psycopg2.connect(db_url)
    c.autocommit = True
    with c.cursor() as cur:
        cur.execute('drop schema public cascade; create schema public;')
        cur.execute(SCHEMA.read_text())
    yield c
    c.close()
