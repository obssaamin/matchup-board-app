"""Pick the 11 starters per side from an nflverse depth chart snapshot.

Each depth chart row has a formation group (`pos_grp`), a position (`pos_abb`), a slot in the formation
(`pos_slot`) and a depth rank (`pos_rank`, 1 = starter). The starter at a slot is the lowest rank there.
Receivers share ranks across slots (WR rank 1 sits in slot 1, rank 2 in slot 2, rank 3 in slot 8), so the
same rule gives WR1, WR2 and WR3.
"""
from __future__ import annotations

import pandas as pd

from ratings import ABB_TO_GRP

OFF_ABBS = ['QB', 'RB', 'WR', 'TE', 'LT', 'LG', 'C', 'RG', 'RT']
DEF_ABBS = ['LDE', 'LDT', 'NT', 'RDT', 'RDE', 'SLB', 'MLB', 'WLB', 'LILB', 'RILB', 'LCB', 'RCB', 'FS', 'SS']
NICKEL = 'NB'


def _pid(row) -> str | None:
    if isinstance(row.gsis_id, str) and row.gsis_id:
        return row.gsis_id
    if isinstance(row.espn_id, str) and row.espn_id:
        return 'espn:' + row.espn_id
    return None


def _starters(rows: pd.DataFrame, abbs: list[str], formation: str, used: set, mark_nickel: bool = False) -> list[dict]:
    out = []
    rows = rows[rows['pos_abb'].isin(abbs + ([NICKEL] if mark_nickel else []))]
    # lowest rank first, so a player listed twice is only used at his best slot
    best = rows.sort_values(['pos_rank', 'pos_slot']).groupby(['pos_abb', 'pos_slot'], sort=False)
    for (abb, slot), grp in best:
        for row in grp.itertuples():
            pid = _pid(row)
            if pid and pid not in used:
                used.add(pid)
                out.append({'player_id': pid, 'name': row.player_name, 'pos_abb': abb, 'pos_slot': int(slot),
                            'grp': ABB_TO_GRP[abb], 'formation': formation, 'sort_order': int(row.pos_rank),
                            'starter': abb != NICKEL})
                break
    return out


def pick_lineup(snapshot: pd.DataFrame) -> tuple[list[dict], list[dict]]:
    """snapshot: depth chart rows for ONE team at ONE point in time. Returns (offense, defense)."""
    grp = snapshot['pos_grp'].astype(str)
    off_rows = snapshot[~grp.str.startswith('Base') & (grp != 'Special Teams')]
    def_rows = snapshot[grp.str.startswith('Base')]
    off_name = off_rows['pos_grp'].iloc[0] if len(off_rows) else None
    def_name = def_rows['pos_grp'].iloc[0] if len(def_rows) else ''
    def_form = '3-4' if '3-4' in def_name else '4-3'
    used: set = set()
    offense = _starters(off_rows, OFF_ABBS, off_name or '3WR 1TE', used)
    defense = _starters(def_rows, DEF_ABBS, def_form, used, mark_nickel=True)
    return offense, defense
