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
