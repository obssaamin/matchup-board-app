"""Who to treat as unavailable before the week's final injury report is out.

Game designations (Out, Doubtful, Questionable) are usually published on Friday. Until then nflverse shows nothing for
the week, so a player who missed last week looked healthy. For a team with no designations yet this week, a player who was Out or Doubtful for the team's last game is carried
forward:

    did not practice, or limited practice                        ->  Questionable
    full practice, or left off the team's practice report        ->  no status
    no practice report yet, missed the last two games or more    ->  Out
    no practice report yet, missed only the last game            ->  Questionable (still listed: many return)

Once the team has any designation for the week, the official report is used as it is.
"""
from __future__ import annotations

import pandas as pd


def carried_statuses(inj: pd.DataFrame, sched: pd.DataFrame, week: int) -> dict[str, str]:
    """player_id -> status to assume for `week`. `inj` and `sched` cover the current season."""
    if not len(inj):
        return {}
    played = sched[sched['home_score'].notna() & (sched['week'] < week)]
    weeks: dict[str, list[int]] = {}
    for g in played.itertuples():
        for team in (g.home_team, g.away_team):
            weeks.setdefault(team, []).append(int(g.week))
    now = inj[inj['week'] == week]
    reported = set(now[now['report_status'].notna()]['team'])
    posted = set(now['team'])
    practice = dict(zip(now['gsis_id'], now['practice_status'].fillna('')))
    ruled = inj[inj['report_status'].isin(['Out', 'Doubtful']) & inj['gsis_id'].notna()]
    missed = set(zip(ruled['gsis_id'], ruled['week'].astype(int)))
    out = {}
    for team, played_weeks in weeks.items():
        if team in reported:
            continue
        played_weeks.sort()
        for pid in ruled[(ruled['week'] == played_weeks[-1]) & (ruled['team'] == team)]['gsis_id']:
            p = practice.get(pid)
            if p is None:
                if team in posted:
                    continue        # healthy enough to be left off this week's report
                again = len(played_weeks) > 1 and (pid, played_weeks[-2]) in missed
                out[pid] = 'Out' if again else 'Questionable'
                continue
            p = str(p).lower()
            if p.startswith('full'):
                continue
            out[pid] = 'Questionable'
    return out
<<<<<<< HEAD


ROSTER_OK = {'ACT', 'INA'}


def sidelined(inj: pd.DataFrame, sched: pd.DataFrame, week: int, roster: dict) -> set[str]:
    """Players to leave out of an upcoming week's lineups: ruled out (officially or carried forward), or off the
    active roster (injured reserve and the like). `roster` is player_id -> (team, status)."""
    status = carried_statuses(inj, sched, week)
    if len(inj):
        now = inj[(inj['week'] == week) & inj['report_status'].notna() & inj['gsis_id'].notna()]
        status.update(zip(now['gsis_id'], now['report_status']))
    out = {pid for pid, s in status.items() if s == 'Out'}
    return out | {pid for pid, (_, s) in roster.items() if s not in ROSTER_OK}


def lost_spot(inj: pd.DataFrame, sched: pd.DataFrame, week: int, roster: dict,
              played: set[tuple[str, int]], starters: set[str]) -> set[str]:
    """Players who missed their team's last two games or more and are no longer a depth chart starter.

    They are not projected, whatever the practice report says, unless they practiced fully this week.
    `played` holds (player_id, week) for this season; `starters` the starters in this week's lineups.
    """
    games = sched[sched['home_score'].notna() & (sched['week'] < week)]
    weeks: dict[str, list[int]] = {}
    for g in games.itertuples():
        for team in (g.home_team, g.away_team):
            weeks.setdefault(team, []).append(int(g.week))
    full = set()
    if len(inj):
        now = inj[inj['week'] == week]
        full = set(now[now['practice_status'].fillna('').str.lower().str.startswith('full')]['gsis_id'])
    appeared = {pid for pid, _ in played}
    out = set()
    for pid, (team, _) in roster.items():
        last_two = sorted(weeks.get(team, []))[-2:]
        if pid in starters or pid in full or pid not in appeared or len(last_two) < 2:
            continue
        if not any((pid, w) in played for w in last_two):
            out.add(pid)
    return out
=======
>>>>>>> 968774b01a4d4829da76cf0b88747f6281def19d
