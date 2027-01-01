#!/usr/bin/env python3
"""Sync nflverse data into Postgres (Neon) and compute matchup ratings.

    DATABASE_URL=postgresql://... python sync/sync.py            # current season
    DATABASE_URL=postgresql://... python sync/sync.py --season 2025

Safe to run as often as you like. Everything is an upsert, so a run only changes what changed.
Ratings and lineups for games that are already final are frozen and not recomputed (use --force to redo them).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import traceback
from pathlib import Path

import numpy as np
import pandas as pd
import psycopg2
import psycopg2.extras as pgx
import nflreadpy as nfl

import kdst
import sleeper
from env import load_env
from availability import carried_statuses, lost_spot, sidelined
from lineups import pick_lineup
from projections import Context as ProjContext, project_week, week_state
from ratings import POS_TO_GRP, WeekModel
from tendency import Tendency
from usage import Usage

ROOT = Path(__file__).resolve().parent.parent
STAT_GROUPS = {'QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'CB', 'S'}


def log(msg: str) -> None:
    print(f'[{time.strftime("%H:%M:%S")}] {msg}', flush=True)


def clean(v):
    """pandas/numpy value -> plain Python value or None."""
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return None
    if v is pd.NaT:
        return None
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.floating,)):
        return None if np.isnan(v) else float(v)
    try:
        if pd.isna(v):
            return None
    except (TypeError, ValueError):
        pass
    return v


def upsert(cur, table: str, cols: list[str], rows: list[tuple], conflict: list[str]) -> int:
    if not rows:
        return 0
    update = [c for c in cols if c not in conflict]
    action = 'update set ' + ', '.join(f'{c}=excluded.{c}' for c in update) if update else 'nothing'
    sql = f'insert into {table} ({",".join(cols)}) values %s on conflict ({",".join(conflict)}) do {action}'
    pgx.execute_values(cur, sql, rows, page_size=1000)
    return len(rows)


# ------------------------------------------------------------------------------------------------
# load
# ------------------------------------------------------------------------------------------------
def load_all(season: int) -> dict:
    def get(name, fn, **kw):
        t = time.time()
        try:
            df = fn(**kw).to_pandas()
        except Exception as e:  # a feed that is not published yet should not stop the rest
            log(f'  {name}: unavailable ({type(e).__name__}: {str(e)[:80]})')
            return pd.DataFrame()
        log(f'  {name}: {len(df):,} rows in {time.time() - t:.1f}s')
        return df

    log('Downloading nflverse data')
    return {
        'teams': get('teams', nfl.load_teams),
        'sched': get('schedules', nfl.load_schedules, seasons=season),
        'rosters': get('rosters', nfl.load_rosters, seasons=season),
        'depth': get('depth charts', nfl.load_depth_charts, seasons=season),
        'ps': get('player stats', nfl.load_player_stats, seasons=season),
        # projections lean on last season too, so week 1 is not a blank slate
        'ps_hist': get('player stats (2 seasons)', nfl.load_player_stats, seasons=[season - 1, season]),
        'sched_hist': get('schedules (2 seasons)', nfl.load_schedules, seasons=[season - 1, season]),
        'ts': get('team stats', nfl.load_team_stats, seasons=season),
        'ts_hist': get('team stats (2 seasons)', nfl.load_team_stats, seasons=[season - 1, season]),
        'snaps_hist': get('snap counts (2 seasons)', nfl.load_snap_counts, seasons=[season - 1, season]),
        'opportunity': get('expected fantasy points', nfl.load_ff_opportunity, seasons=[season - 1, season]),
        'rosters_weekly': get('weekly rosters', nfl.load_rosters_weekly, seasons=season),
        'rosters_hist': get('rosters (2 seasons)', nfl.load_rosters, seasons=[season - 1, season]),
        'snaps': get('snap counts', nfl.load_snap_counts, seasons=season),
        'inj': get('injuries', nfl.load_injuries, seasons=season),
    }


# ------------------------------------------------------------------------------------------------
# tables
# ------------------------------------------------------------------------------------------------
def team_rows(teams: pd.DataFrame, sched: pd.DataFrame) -> list[tuple]:
    codes = set(sched['away_team']) | set(sched['home_team'])
    rows = []
    for t in teams.itertuples():
        if t.team_abbr not in codes:
            continue
        nick = t.team_nick
        city = t.team_name[: -len(nick)].strip() if t.team_name.endswith(nick) else t.team_name
        rows.append((t.team_abbr, t.team_name, nick, city, clean(t.team_conf), clean(t.team_division),
                     clean(t.team_color), clean(t.team_color2)))
    return rows


def fnum(v):
    v = clean(v)
    return None if v is None else float(v)


def inum(v):
    v = clean(v)
    return None if v is None else int(round(float(v)))


GAME_COLS = ['game_id', 'season', 'week', 'game_type', 'kickoff', 'away_team', 'home_team', 'away_score', 'home_score', 'stadium',
             'espn_id', 'spread_line', 'total_line', 'home_moneyline', 'away_moneyline', 'roof', 'temp', 'wind']


def game_rows(sched: pd.DataFrame) -> list[tuple]:
    rows = []
    for g in sched.itertuples():
        hhmm = g.gametime if isinstance(g.gametime, str) and g.gametime else '13:00'
        kick = pd.Timestamp(f'{g.gameday} {hhmm}').tz_localize('America/New_York').tz_convert('UTC').to_pydatetime()
        as_, hs = clean(g.away_score), clean(g.home_score)
        espn = clean(getattr(g, 'espn', None))
        rows.append((g.game_id, int(g.season), int(g.week), g.game_type, kick, g.away_team, g.home_team,
                     None if as_ is None else int(as_), None if hs is None else int(hs), clean(g.stadium),
                     None if espn is None else str(espn).split('.')[0], fnum(g.spread_line), fnum(g.total_line),
                     inum(g.home_moneyline), inum(g.away_moneyline), clean(g.roof), inum(g.temp), inum(g.wind)))
    return rows


def split_name(full) -> str:
    if not isinstance(full, str):
        return '?'
    parts = full.split()
    if len(parts) >= 2 and parts[-1].rstrip('.') in {'Jr', 'Sr', 'II', 'III', 'IV', 'V'} and len(parts) >= 3:
        return ' '.join(parts[-2:])
    return parts[-1] if parts else (full or '?')


def photo_url(v) -> str | None:
    """The roster feed's headshot link. Some NFL.com links carry a placeholder where the image settings go."""
    if not isinstance(v, str) or not v.startswith('http'):
        return None
    return v.replace('{formatInstructions}', 'f_auto,q_auto').replace('http://', 'https://', 1)


def player_rows(d: dict) -> list[tuple]:
    people: dict[str, dict] = {}

    def put(pid: str, rec: dict) -> None:
        old = people.get(pid)
        if old and not rec.get('espn'):
            rec['espn'] = old.get('espn')            # a later, less complete source must not erase the ESPN id
        people[pid] = rec

    def espn_of(v):
        v = clean(v)
        return None if v is None else str(v).split('.')[0]

    # lowest priority first, later sources overwrite
    for r in d['depth'].drop_duplicates('gsis_id').itertuples() if len(d['depth']) else []:
        if isinstance(r.gsis_id, str) and r.gsis_id and isinstance(r.player_name, str):
            put(r.gsis_id, {'full': r.player_name, 'last': split_name(r.player_name), 'pos': r.pos_abb, 'team': r.team,
                            'jersey': None, 'espn': espn_of(r.espn_id)})
    for r in d['ps'].drop_duplicates('player_id', keep='last').itertuples() if len(d['ps']) else []:
        if not isinstance(r.player_display_name, str):
            continue
        put(r.player_id, {'full': r.player_display_name, 'last': split_name(r.player_display_name), 'pos': r.position,
                          'team': r.team, 'jersey': None, 'espn': None})
    ro = d['rosters']
    if len(ro):
        latest = ro.sort_values('week').drop_duplicates('gsis_id', keep='last')
        for r in latest.itertuples():
            if isinstance(r.gsis_id, str) and r.gsis_id and isinstance(r.full_name, str):
                jersey = clean(r.jersey_number)
                put(r.gsis_id, {'full': r.full_name, 'last': clean(r.last_name) or split_name(r.full_name),
                                'pos': r.position, 'team': r.team, 'jersey': None if jersey is None else int(jersey),
                                'espn': espn_of(r.espn_id), 'photo': photo_url(getattr(r, 'headshot_url', None))})
    # depth chart players without a gsis id (rare) get an espn key
    for r in d['depth'].itertuples() if len(d['depth']) else []:
        if not (isinstance(r.gsis_id, str) and r.gsis_id) and isinstance(r.espn_id, str) and r.espn_id and isinstance(r.player_name, str):
            people.setdefault('espn:' + r.espn_id, {'full': r.player_name, 'last': split_name(r.player_name), 'pos': r.pos_abb,
                                                    'team': r.team, 'jersey': None, 'espn': r.espn_id})
    return [(pid, p['full'], p['last'], p['pos'], p['team'], p['jersey'], p.get('espn'), p.get('photo')) for pid, p in people.items()]


def stat_dict(grp: str, r: dict, team_sacks: float, team_rush: float) -> dict:
    def g(k):
        v = r.get(k)
        return 0.0 if v is None or pd.isna(v) else float(v)

    def rd(x):
        return round(x, 1) if abs(x - round(x)) > 1e-9 else int(round(x))

    if grp == 'QB':
        s = dict(cmp=g('completions'), att=g('attempts'), pyd=g('passing_yards'), ptd=g('passing_tds'),
                 int=g('passing_interceptions'), sk=g('sacks_suffered'), ryd=g('rushing_yards'))
    elif grp == 'RB':
        s = dict(car=g('carries'), ryd=g('rushing_yards'), rtd=g('rushing_tds'), rec=g('receptions'),
                 tgt=g('targets'), recyd=g('receiving_yards'), rectd=g('receiving_tds'))
    elif grp in ('WR', 'TE'):
        s = dict(rec=g('receptions'), tgt=g('targets'), recyd=g('receiving_yards'), rectd=g('receiving_tds'),
                 car=g('carries'), ryd=g('rushing_yards'))
    elif grp == 'OL':
        s = dict(snaps=g('offense_snaps'), snap_pct=g('offense_pct') * 100, tm_sk=team_sacks, tm_ryd=team_rush)
    else:
        s = dict(tkl=g('def_tackles_solo') + g('def_tackles_with_assist'), tfl=g('def_tackles_for_loss'),
                 sck=g('def_sacks'), qbh=g('def_qb_hits'), pd=g('def_pass_defended'), int=g('def_interceptions'),
                 ff=g('def_fumbles_forced'), snaps=g('defense_snaps'), snap_pct=g('defense_pct') * 100)
    if grp in ('QB', 'RB', 'WR', 'TE'):
        s['ppr'] = g('fantasy_points_ppr')
        s['snaps'], s['snap_pct'] = g('offense_snaps'), g('offense_pct') * 100
        s['fl'] = g('sack_fumbles_lost') + g('rushing_fumbles_lost') + g('receiving_fumbles_lost')
        s['car'], s['rtd'] = g('carries'), g('rushing_tds')
        if grp != 'QB':
            s['ay'], s['tgt_pct'] = g('receiving_air_yards'), g('target_share') * 100
    return {k: rd(v) for k, v in s.items()}


def player_game_rows(d: dict, season: int) -> list[tuple]:
    ps, snaps, ts, ro, sched = d['ps'], d['snaps'], d['ts'], d['rosters'], d['sched']
    if not len(ps) and not len(snaps):
        return []
    # snap counts use PFR ids; rosters link them to gsis ids
    pfr = ro[['pfr_id', 'gsis_id']].dropna().drop_duplicates('pfr_id') if len(ro) else pd.DataFrame(columns=['pfr_id', 'gsis_id'])
    sn = snaps.rename(columns={'pfr_player_id': 'pfr_id'}).merge(pfr, on='pfr_id', how='inner').rename(columns={'gsis_id': 'player_id'})
    sn = sn[['player_id', 'week', 'team', 'position', 'offense_snaps', 'offense_pct', 'defense_snaps', 'defense_pct']]
    sn = sn.rename(columns={'team': 'team_sn', 'position': 'position_sn'})
    p = ps.rename(columns={'team': 'team_ps', 'position': 'position_ps'})
    m = p.merge(sn, on=['player_id', 'week'], how='outer')
    m['team'] = m['team_ps'].fillna(m['team_sn'])
    m['position'] = m['position_ps'].fillna(m['position_sn'])
    m['grp'] = m['position'].map(POS_TO_GRP)
    m = m[m['grp'].isin(STAT_GROUPS) & m['team'].notna()]

    opp = {}
    for g in sched.itertuples():
        opp[(g.away_team, int(g.week))] = (g.home_team, True)
        opp[(g.home_team, int(g.week))] = (g.away_team, False)
    tkey = {}
    if len(ts):
        for r in ts.itertuples():
            tkey[(r.team, int(r.week))] = (clean(r.sacks_suffered) or 0, clean(r.rushing_yards) or 0)

    rows = []
    for r in m.to_dict('records'):
        wk = int(r['week'])
        o, away = opp.get((r['team'], wk), (None, None))
        sk, ry = tkey.get((r['team'], wk), (0, 0))
        rows.append((r['player_id'], season, wk, r['team'], o, away, r['grp'],
                     json.dumps(stat_dict(r['grp'], r, float(sk), float(ry)))))
    return rows


def injury_rows(inj: pd.DataFrame) -> list[tuple]:
    if not len(inj):
        return []
    inj = inj[inj['report_status'].notna() & inj['gsis_id'].notna()]
    rows = {}
    for r in inj.itertuples():
        detail = clean(r.report_primary_injury)
        rows[(int(r.season), int(r.week), r.gsis_id)] = (int(r.season), int(r.week), r.gsis_id, r.team, r.report_status, detail)
    return list(rows.values())


# ------------------------------------------------------------------------------------------------
# lineups + ratings
# ------------------------------------------------------------------------------------------------
def latest_rosters(rosters: pd.DataFrame) -> dict:
    """player_id -> (team, roster status), from each player's latest row."""
    if not len(rosters):
        return {}
    latest = rosters.sort_values('week').drop_duplicates('gsis_id', keep='last')
    return {r.gsis_id: (r.team, r.status) for r in latest.itertuples() if isinstance(r.gsis_id, str)}


def build_lineups_and_ratings(cur, d: dict, season: int, force: bool) -> dict:
    sched, depth = d['sched'], d['depth']
    if not len(depth):
        log('No depth charts available, skipping lineups and ratings')
        return {'games_rated': 0}
    depth = depth.copy()
    depth['t'] = pd.to_datetime(depth['dt'], utc=True).dt.tz_localize(None)   # naive UTC
    by_team = {t: g for t, g in depth.groupby('team')}
    snap_times = {t: np.sort(g['t'].unique()) for t, g in by_team.items()}

    cur.execute('select distinct game_id from ratings')
    done = {r[0] for r in cur.fetchall()}
    cur.execute('select game_id from games where season=%s and home_score is not null and away_score is not null', (season,))
    final = {r[0] for r in cur.fetchall()}
    todo = [g for g in sched.itertuples() if force or not (g.game_id in final and g.game_id in done)]
    log(f'Rating {len(todo)} games ({len(sched) - len(todo)} frozen)')

    teams = sorted(set(sched['away_team']) | set(sched['home_team']))
    ts, ps = d['ts'], d['ps']
    models: dict[int, WeekModel] = {}

    def lineup_at(team: str, kickoff: pd.Timestamp, skip: set):
        """Starters from the latest depth chart snapshot at or before kickoff (earliest snapshot if none)."""
        times = snap_times.get(team)
        if times is None or not len(times):
            return None
        kt = np.datetime64(kickoff.tz_convert('UTC').tz_localize(None))
        before = times[times <= kt]
        pick = before.max() if len(before) else times.min()
        g = by_team[team]
        g = g[g['t'] == pick]
        return pick_lineup(g[~g['gsis_id'].isin(skip)])

    lineup_rows, rating_rows, ids = [], [], []
    latest_roster = latest_rosters(d['rosters'])
    for g in todo:
        hhmm = g.gametime if isinstance(g.gametime, str) and g.gametime else '13:00'
        kick = pd.Timestamp(f'{g.gameday} {hhmm}').tz_localize('America/New_York').tz_convert('UTC')
        # finished games keep the depth chart as it stood
        skip = set() if g.game_id in final else sidelined(d['inj'], sched, int(g.week), latest_roster)
        a, h = lineup_at(g.away_team, kick, skip), lineup_at(g.home_team, kick, skip)
        if not a or not h:
            continue
        wk = int(g.week)
        if wk not in models:
            models[wk] = WeekModel(ts, ps, wk, teams)
        off_a, def_a = a
        off_h, def_h = h
        r_off_a, r_def_h = models[wk].rate(g.away_team, off_a, g.home_team, def_h)
        r_off_h, r_def_a = models[wk].rate(g.home_team, off_h, g.away_team, def_a)
        ids.append(g.game_id)
        for team, side, entries in ((g.away_team, 'off', off_a), (g.away_team, 'def', def_a),
                                    (g.home_team, 'off', off_h), (g.home_team, 'def', def_h)):
            for e in entries:
                lineup_rows.append((g.game_id, team, side, e['pos_abb'], e['pos_slot'], e['grp'], e['formation'],
                                    e['sort_order'], e['starter'], e['player_id']))
        for team, side, rows in ((g.away_team, 'off', r_off_a), (g.home_team, 'def', r_def_h),
                                 (g.home_team, 'off', r_off_h), (g.away_team, 'def', r_def_a)):
            for r in rows:
                rating_rows.append((g.game_id, team, side, r['player_id'], r['rating'], r['team_part'], r['indiv_part'], r['faces']))

    if ids:
        cur.execute('delete from lineups where game_id = any(%s)', (ids,))
        cur.execute('delete from ratings where game_id = any(%s)', (ids,))
    upsert(cur, 'lineups', ['game_id', 'team', 'side', 'pos_abb', 'pos_slot', 'grp', 'formation', 'sort_order', 'starter', 'player_id'],
           lineup_rows, ['game_id', 'team', 'side', 'pos_abb', 'pos_slot'])
    upsert(cur, 'ratings', ['game_id', 'team', 'side', 'player_id', 'rating', 'team_part', 'indiv_part', 'faces_player_id'],
           rating_rows, ['game_id', 'team', 'side', 'player_id'])
    return {'games_rated': len(ids), 'lineup_rows': len(lineup_rows), 'rating_rows': len(rating_rows)}


# ------------------------------------------------------------------------------------------------
# projections
# ------------------------------------------------------------------------------------------------
PROJECT_AHEAD_DAYS = 10     # betting lines and injury reports only exist a week or so ahead


def build_projections(cur, d: dict, season: int, force: bool) -> dict:
    """Pre-game PPR projections for every game that has a lineup and is either final or about to be played.

    Final games keep the projection they had before kickoff (use --force to recompute).
    """
    if not len(d['ps_hist']):
        log('No player stats available, skipping projections')
        return {'games_projected': 0}
    cur.execute('select game_id, week, kickoff, (home_score is not null and away_score is not null) from games where season=%s', (season,))
    games = cur.fetchall()
    cur.execute('select distinct game_id from projections')
    done = {r[0] for r in cur.fetchall()}
    cur.execute('select distinct game_id from lineups')
    have_lineup = {r[0] for r in cur.fetchall()}
    horizon = pd.Timestamp.now(tz='UTC') + pd.Timedelta(days=PROJECT_AHEAD_DAYS)
    todo = [g for g in games if g[0] in have_lineup and (g[3] or pd.Timestamp(g[2]) <= horizon)
            and (force or not (g[3] and g[0] in done))]
    log(f'Projecting {len(todo)} games')
    if not todo:
        return {'games_projected': 0}
    ids = [g[0] for g in todo]

    # matchup ratings (and the unit average, for players who are not listed starters) and the depth chart quarterback
    cur.execute("""select r.game_id, r.player_id, r.rating::float, l.team, l.grp
                     from ratings r join lineups l on l.game_id = r.game_id and l.team = r.team and l.side = r.side and l.player_id = r.player_id
                    where r.side = 'off' and r.game_id = any(%s)""", (ids,))
    ratings, acc = {}, {}
    for gid, pid, rating, team, grp in cur.fetchall():
        ratings[(gid, pid)] = rating
        acc.setdefault((gid, team, grp), []).append(rating)
    ratings.update({k: float(np.mean(v)) for k, v in acc.items()})
    cur.execute("select game_id, team, player_id from lineups where side = 'off' and pos_abb = 'QB' and game_id = any(%s)", (ids,))
    lineup_qb = {f'{gid}|{team}': pid for gid, team, pid in cur.fetchall()}

    inj = d['inj']
    inj_by_week: dict[int, dict[str, str]] = {}
    if len(inj):
        for r in inj[inj['report_status'].notna() & inj['gsis_id'].notna()].itertuples():
            inj_by_week.setdefault(int(r.week), {})[r.gsis_id] = r.report_status
    roster_map = latest_rosters(d['rosters'])
    cur.execute('select player_id, week from player_games where season=%s', (season,))
    played = {(pid, wk) for pid, wk in cur.fetchall()}
    cur.execute("select game_id, player_id from lineups where side = 'off' and starter and game_id = any(%s)", (ids,))
    starters: dict[str, set] = {}
    for gid, pid in cur.fetchall():
        starters.setdefault(gid, set()).add(pid)

    ctx = ProjContext(d['ps_hist'], d['sched_hist'])
    ro = d['rosters']
    kickers = set(ro[ro['position'] == 'K']['gsis_id']) if len(ro) else set()
    kd_table = kdst.team_table(d['ts_hist'], d['sched_hist']) if len(d['ts_hist']) else None
    sched = d['sched']
    tendency = Tendency(ctx, d['sched_hist'], inj)
    usage = Usage(d['ps_hist'], d['snaps_hist'], d['opportunity'], d['rosters_hist'])
    rows = []
    by_week: dict[int, list] = {}
    for g in todo:
        by_week.setdefault(g[1], []).append(g)
    for wk, gs in sorted(by_week.items()):
        state = week_state(ctx, season, wk)
        adj = tendency.before(season, wk)
        for is_final in (True, False):
            sel = [g[0] for g in gs if bool(g[3]) == is_final]
            if not sel:
                continue
            # A finished week uses that week's roster, so players on injured reserve then are left out. An upcoming
            # week uses the latest roster, plus last game's Out players until this week's designations are posted.
            injured = inj_by_week.get(wk, {})
            if is_final:
                w = d['rosters_weekly']
                w = w[w['week'] == wk] if len(w) else w
                roster = {r.gsis_id: (r.team, r.status) for r in w.itertuples() if isinstance(r.gsis_id, str)} or None
            else:
                roster = roster_map
                injured = {**carried_statuses(inj, sched, wk), **injured}
                first_string = set().union(*(starters.get(gid, set()) for gid in sel))
                skill = {pid: v for pid, v in roster_map.items() if pid not in kickers}
                injured.update(dict.fromkeys(lost_spot(inj, sched, wk, skill, played, first_string), 'Out'))
            out = project_week(ctx, season, wk, sched[sched['game_id'].isin(sel)], injured, ratings,
                               rosters=roster, lineup_qb=lineup_qb, state=state, tendency=adj)
            usage.apply(out, season, wk)
            for r in out:
                rows.append((r['game_id'], r['player_id'], r['team'], r['grp'], round(r['proj_ppr'], 1), round(r['floor_ppr'], 1),
                             round(r['ceil_ppr'], 1), json.dumps(r['proj']), json.dumps(r['drivers']), r['confidence'], r['status']))
            if kd_table is None:
                continue
            for r in kdst.project(kd_table, d['ps_hist'], season, wk, sched[sched['game_id'].isin(sel)], injured,
                                  rosters=roster):
                rows.append((r['game_id'], r['player_id'], r['team'], r['grp'], round(r['proj_ppr'], 1), round(r['floor_ppr'], 1),
                             round(r['ceil_ppr'], 1), json.dumps(r['proj']), json.dumps(r['drivers']), r['confidence'], r['status']))
    cur.execute('delete from projections where game_id = any(%s)', (ids,))
    upsert(cur, 'projections', ['game_id', 'player_id', 'team', 'grp', 'proj_ppr', 'floor_ppr', 'ceil_ppr', 'proj', 'drivers', 'confidence', 'availability'],
           rows, ['game_id', 'player_id'])
    return {'games_projected': len(todo), 'projection_rows': len(rows)}


# ------------------------------------------------------------------------------------------------
def main() -> int:
    load_env()
    ap = argparse.ArgumentParser()
    ap.add_argument('--season', type=int, default=int(os.environ.get('SEASON', 0)) or None)
    ap.add_argument('--force', action='store_true', help='recompute lineups and ratings for final games too')
    ap.add_argument('--schema-only', action='store_true')
    args = ap.parse_args()

    url = os.environ.get('DATABASE_URL')
    if not url:
        print('DATABASE_URL is not set', file=sys.stderr)
        return 2
    season = args.season or nfl.get_current_season()

    conn = psycopg2.connect(url)
    cur = conn.cursor()
    cur.execute((ROOT / 'db' / 'schema.sql').read_text())
    conn.commit()
    if args.schema_only:
        log('Schema applied')
        return 0

    cur.execute('insert into sync_runs (started_at) values (now()) returning id')
    run_id = cur.fetchone()[0]
    conn.commit()
    try:
        log(f'Season {season}')
        d = load_all(season)
        if not len(d['sched']):
            raise RuntimeError(f'No schedule found for {season}')
        summary = {'season': season}

        summary['teams'] = upsert(cur, 'teams', ['abbr', 'name', 'nick', 'city', 'conf', 'division', 'color', 'color2'],
                                  team_rows(d['teams'], d['sched']), ['abbr'])
        summary['games'] = upsert(cur, 'games', GAME_COLS,
                                  game_rows(d['sched']), ['game_id'])
        summary['players'] = upsert(cur, 'players', ['player_id', 'full_name', 'last_name', 'position', 'team', 'jersey_number', 'espn_id', 'headshot_url'],
                                    player_rows(d), ['player_id'])
        summary['player_games'] = upsert(cur, 'player_games', ['player_id', 'season', 'week', 'team', 'opponent', 'is_away', 'grp', 'stats'],
                                         player_game_rows(d, season), ['player_id', 'season', 'week'])
        # kickers and team defenses: D/ST needs a name, and both need their real points to compare with projections
        upsert(cur, 'players', ['player_id', 'full_name', 'last_name', 'position', 'team'],
               [(f'DST:{t[0]}', f'{t[2]} D/ST', f'{t[2]} D/ST', 'DST', t[0]) for t in team_rows(d['teams'], d['sched'])], ['player_id'])
        if len(d['ts_hist']):
            where = {(g.week, tm): (op, away) for g in d['sched'].itertuples()
                     for tm, op, away in ((g.away_team, g.home_team, True), (g.home_team, g.away_team, False))}
            table = kdst.team_table(d['ts_hist'], d['sched_hist'])
            upsert(cur, 'player_games', ['player_id', 'season', 'week', 'team', 'opponent', 'is_away', 'grp', 'stats'],
                   [(pid, season, wk, tm, op, where.get((wk, tm), (None, None))[1], grp, json.dumps(stats))
                    for pid, wk, tm, op, grp, stats in kdst.actual_rows(table, d['ps'], season)], ['player_id', 'season', 'week'])
        summary['injuries'] = upsert(cur, 'injuries', ['season', 'week', 'player_id', 'team', 'status', 'detail'],
                                     injury_rows(d['inj']), ['season', 'week', 'player_id'])
        log(f'Loaded {summary}')
        summary.update(sleeper.refresh(cur, roster_ids=sleeper.roster_ids(d['rosters'])))   # at most once a day
        summary.update(build_lineups_and_ratings(cur, d, season, args.force))
        summary.update(build_projections(cur, d, season, args.force))
        cur.execute('update sync_runs set finished_at=now(), ok=true, summary=%s where id=%s', (json.dumps(summary), run_id))
        conn.commit()
        log(f'Done {summary}')
        return 0
    except Exception as e:
        conn.rollback()
        traceback.print_exc()
        cur.execute('update sync_runs set finished_at=now(), ok=false, error=%s where id=%s', (f'{type(e).__name__}: {e}'[:1000], run_id))
        conn.commit()
        return 1
    finally:
        conn.close()


if __name__ == '__main__':
    sys.exit(main())
