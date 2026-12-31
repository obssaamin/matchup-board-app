"""Map Sleeper player ids to ours, so the Lineup tab can show a Sleeper roster with our projections and ratings.

Sleeper's player list (GET /players/nfl, about 5 MB) carries each player's NFL gsis id. Sleeper asks that it be
downloaded at most once a day and stored, so the sync keeps it in `sleeper_players` and refreshes it after
REFRESH_HOURS. Where Sleeper has no gsis id, nflverse's rosters (which list a sleeper_id) fill the gap.

Team defenses are listed by team code (player id "BUF", position "DEF") and map to our "DST:BUF" ids.
Sleeper's API is free for non-commercial use; commercial use needs a license from Sleeper.
"""
from __future__ import annotations

import json
import re
import urllib.request
from datetime import datetime, timedelta, timezone

PLAYERS_URL = 'https://api.sleeper.app/v1/players/nfl'
REFRESH_HOURS = 20
FANTASY = {'QB', 'RB', 'WR', 'TE', 'K', 'DEF'}
POSITION = {'FB': 'RB'}
TEAM_ALIASES = {'LAR': 'LA', 'JAC': 'JAX', 'WSH': 'WAS', 'OAK': 'LV', 'SD': 'LAC', 'STL': 'LA'}   # Sleeper -> nflverse
GSIS = re.compile(r'^00-\d{7}$')
COLS = ['sleeper_id', 'gsis_id', 'full_name', 'position', 'team', 'injury_status']


def team(code) -> str | None:
    if not isinstance(code, str) or not code.strip():
        return None
    code = code.strip().upper()
    return TEAM_ALIASES.get(code, code)


def _gsis(v) -> str | None:
    v = v.strip() if isinstance(v, str) else None
    return v if v and GSIS.match(v) else None


def player_rows(raw: dict, roster_ids: dict[str, str] | None = None) -> list[tuple]:
    """Rows for `sleeper_players` from Sleeper's /players/nfl object. `roster_ids`: sleeper_id -> gsis_id from nflverse."""
    roster_ids = roster_ids or {}
    rows = []
    for sid, p in raw.items():
        if not isinstance(p, dict):
            continue
        pos = POSITION.get(p.get('position'), p.get('position'))
        if pos not in FANTASY:
            continue
        tm = team(p.get('team'))
        if pos == 'DEF':
            code = team(sid) or tm
            rows.append((str(sid), f'DST:{code}', f'{code} D/ST', 'DEF', code, None))
            continue
        name = p.get('full_name') or ' '.join(x for x in (p.get('first_name'), p.get('last_name')) if x) or None
        gsis = _gsis(p.get('gsis_id')) or _gsis(roster_ids.get(str(sid)))
        rows.append((str(sid), gsis, name, pos, tm, p.get('injury_status') or None))
    return rows


def needs_refresh(last: datetime | None, now: datetime) -> bool:
    return last is None or now - last >= timedelta(hours=REFRESH_HOURS)


def _fetch() -> dict:
    req = urllib.request.Request(PLAYERS_URL, headers={'accept': 'application/json', 'user-agent': 'matchup-board-sync'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def refresh(cur, fetch=_fetch, now: datetime | None = None, roster_ids: dict[str, str] | None = None) -> dict:
    """Download and store Sleeper's player list if the stored copy is older than REFRESH_HOURS. Never raises."""
    now = now or datetime.now(timezone.utc)
    cur.execute('select max(updated_at) from sleeper_players')
    if not needs_refresh(cur.fetchone()[0], now):
        return {'sleeper_players': 'fresh'}
    try:
        rows = player_rows(fetch(), roster_ids)
    except Exception as e:  # Sleeper being down must not stop the rest of the sync
        return {'sleeper_players': f'unavailable ({type(e).__name__}: {str(e)[:80]})'}
    if rows:
        import psycopg2.extras as pgx
        pgx.execute_values(
            cur, f'insert into sleeper_players ({",".join(COLS)}, updated_at) values %s on conflict (sleeper_id) do update set '
            + ', '.join(f'{c}=excluded.{c}' for c in COLS[1:]) + ', updated_at=excluded.updated_at',
            [r + (now,) for r in rows], page_size=2000)
    return {'sleeper_players': len(rows)}


def roster_ids(rosters) -> dict[str, str]:
    """sleeper_id -> gsis_id from nflverse rosters (their sleeper_id column), used where Sleeper lacks a gsis id."""
    if not len(rosters) or 'sleeper_id' not in rosters or 'gsis_id' not in rosters:
        return {}
    out = {}
    for sid, gsis in zip(rosters['sleeper_id'], rosters['gsis_id']):
        if sid is None or gsis is None or sid != sid or gsis != gsis:      # None or NaN
            continue
        sid = str(sid).split('.')[0].strip()
        if sid and _gsis(gsis):
            out[sid] = gsis.strip()
    return out
