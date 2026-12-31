-- Matchup Board schema. Safe to run repeatedly (the sync job applies it on every run).

create table if not exists teams (
  abbr      text primary key,          -- nflverse code, e.g. LA, TEN
  name      text not null,             -- Los Angeles Rams
  nick      text not null,             -- Rams
  city      text not null,             -- Los Angeles
  conf      text,
  division  text,
  color     text,
  color2    text
);

create table if not exists games (
  game_id    text primary key,         -- nflverse game_id, e.g. 2026_10_JAX_TEN
  season     int  not null,
  week       int  not null,
  game_type  text not null,            -- REG, WC, DIV, CON, SB
  kickoff    timestamptz not null,
  away_team  text not null references teams(abbr),
  home_team  text not null references teams(abbr),
  away_score int,
  home_score int,
  stadium    text,
  updated_at timestamptz not null default now()
);
create index if not exists games_season_week_idx on games (season, week, kickoff);

create table if not exists players (
  player_id     text primary key,      -- gsis_id
  full_name     text not null,
  last_name     text not null,
  position      text,
  team          text,
  jersey_number int,
  espn_id       text,                  -- links nflverse players to the live ESPN boxscore
  updated_at    timestamptz not null default now()
);

-- Starting lineup per team per game, taken from the depth chart snapshot at kickoff
-- (or the latest snapshot for games that have not started).
create table if not exists lineups (
  game_id    text not null references games(game_id) on delete cascade,
  team       text not null,
  side       text not null check (side in ('off','def')),
  pos_abb    text not null,            -- QB, RB, WR, TE, LT, LG, C, RG, RT, LDE, LDT, NT, RDT, RDE, SLB, MLB, WLB, LILB, RILB, LCB, RCB, FS, SS, NB
  pos_slot   int  not null,
  grp        text not null,            -- QB RB WR TE OL DL LB CB S
  formation  text,                     -- 3WR 1TE / 4-3 / 3-4
  sort_order int  not null,            -- depth rank within the position (WR1, WR2, WR3)
  starter    boolean not null default true,  -- false for the nickel corner (used by the model, not shown)
  player_id  text not null,
  primary key (game_id, team, side, pos_abb, pos_slot)
);

-- Matchup rating for each starter. 0.0 to 10.0, where 10 is the easiest matchup (see schema_migrations below).
create table if not exists ratings (
  game_id          text not null references games(game_id) on delete cascade,
  team             text not null,
  side             text not null check (side in ('off','def')),
  player_id        text not null,
  rating           numeric(3,1) not null check (rating >= 0 and rating <= 10),
  team_part        numeric(4,3),       -- 0..1 unit-level component
  indiv_part       numeric(4,3),       -- 0..1 head-to-head component
  faces_player_id  text,               -- primary opponent this player lines up against
  primary key (game_id, team, side, player_id)
);

-- One row per player per week. `stats` holds the columns shown on the Stats tab.
create table if not exists player_games (
  player_id text not null,
  season    int  not null,
  week      int  not null,
  team      text not null,
  opponent  text,
  is_away   boolean,
  grp       text not null,
  stats     jsonb not null,
  primary key (player_id, season, week)
);
create index if not exists player_games_team_idx on player_games (season, team, week);

create table if not exists injuries (
  season    int  not null,
  week      int  not null,
  player_id text not null,
  team      text not null,
  status    text not null,             -- Out, Doubtful, Questionable
  detail    text,
  primary key (season, week, player_id)
);

create table if not exists sync_runs (
  id          bigserial primary key,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  ok          boolean,
  summary     jsonb,
  error       text
);


-- ---------------------------------------------------------------------------------------------
-- Added for projections and live scoring. These alter statements are safe to run repeatedly.
-- ---------------------------------------------------------------------------------------------

-- Betting market (nflverse schedules). spread_line > 0 means the HOME team is favored by that many points.
alter table games add column if not exists espn_id        text;
alter table games add column if not exists spread_line    numeric(4,1);
alter table games add column if not exists total_line     numeric(4,1);
alter table games add column if not exists home_moneyline int;
alter table games add column if not exists away_moneyline int;
alter table games add column if not exists roof           text;
alter table games add column if not exists temp           int;
alter table games add column if not exists wind           int;
alter table players add column if not exists espn_id      text;
alter table players add column if not exists headshot_url text;   -- nflverse roster photo link (NFL.com / ESPN)
create index if not exists players_espn_idx on players (espn_id);

-- Pre-game PPR projection for each fantasy-relevant player (QB, RB, WR, TE).
-- `proj` is the projected stat line, `drivers` explains what moved the number.
create table if not exists projections (
  game_id    text not null references games(game_id) on delete cascade,
  player_id  text not null,
  team       text not null,
  grp        text not null,
  proj_ppr   numeric(5,1) not null,
  floor_ppr  numeric(5,1) not null,    -- roughly the 20th percentile outcome
  ceil_ppr   numeric(5,1) not null,    -- roughly the 80th percentile outcome
  proj       jsonb not null,           -- {pyd, ptd, int, car, ryd, rtd, tgt, rec, recyd, rectd}
  drivers    jsonb not null,           -- {base, market_pct, matchup_pct, rating, ...}
  confidence text not null,            -- high, medium, low
  availability text,                   -- injury status folded into the number, if any
  primary key (game_id, player_id)
);
create index if not exists projections_team_idx on projections (game_id, team, proj_ppr desc);


-- Sleeper player ids mapped to ours (gsis ids, or DST:<team> for team defenses), for the Lineup tab.
-- Refreshed by the sync at most once a day, as Sleeper asks (see sync/sleeper.py).
create table if not exists sleeper_players (
  sleeper_id    text primary key,
  gsis_id       text,
  full_name     text,
  position      text,
  team          text,
  injury_status text,
  updated_at    timestamptz not null default now()
);
create index if not exists sleeper_players_gsis_idx on sleeper_players (gsis_id);

-- ---------------------------------------------------------------------------------------------
-- One-time data migrations. Each runs once per database and records itself, so applying this file again is safe.
-- ---------------------------------------------------------------------------------------------
create table if not exists schema_migrations (
  name       text primary key,
  applied_at timestamptz not null default now()
);

-- Ratings used to mean 10 = hardest. They now mean 10 = easiest (best for the player). Lineups and ratings for final
-- games are frozen, so flip what is stored rather than waiting for a recompute.
do $$
begin
  if not exists (select 1 from schema_migrations where name = 'rating_scale_10_is_easiest') then
    update ratings set rating = 10 - rating;
    update projections
       set drivers = jsonb_set(drivers, '{rating}', to_jsonb(round(10 - (drivers->>'rating')::numeric, 1)))
     where jsonb_typeof(drivers->'rating') = 'number';
    insert into schema_migrations (name) values ('rating_scale_10_is_easiest');
  end if;
end $$;
