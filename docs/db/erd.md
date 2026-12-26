# Phase 2 database: entity-relationship diagram

The decisions behind the schema are in [ADR 0011](../adr/0011-phase-2-database-schema.md). The migrations in [`db/`](../../db/src/untraded_db/migrations/versions/) are the source of truth (ADR 0006); this page shows the schema **after the last one, 0029**. [schema.sql](schema.sql) is the reference schema of ADR 0011, kept identical to migration 0001, which a test checks (`db/tests/test_migrations.py`): it does not hold the later migrations.

Every table and column is shown. Solid lines are foreign keys; dotted lines are links by Steam id that have no foreign key constraint (event and metric rows keep the Steam ids of every player of a match). Types: `char1` is `char(1)`, `char64` is `char(64)`, `text_array` is `text[]`, `double` is `double precision`.

| Migration | Adds |
|---|---|
| 0001 initial | the reference schema of ADR 0011 (tenancy, ingestion, matches, canonical events, metrics, advice, job queue, row-level security) |
| 0002 sessions | `match.ended_at`, `auth_session`, play sessions and their report, the `untraded_api` role |
| 0003 metric direction | `metric_definition.better` |
| 0004 level reference | `level_reference`; `play_session.reference_kind`, `reference_level_low`, `reference_level_high` |
| 0005 session advice | `advice.session_id`, `cost`, `events`, `rounds_touched`, `rounds_lost`; the API may write `advice_feedback` |
| 0006 metric cases | `metric_definition.cases`, `signed` |
| 0007 consent | `consent`, the `consent_current` view |
| 0008 invitations | `invitation`; first sign-in of an invited account; the player's own source functions |
| 0009 erasure | `request_erasure`, `request_my_erasure` |
| 0010 uploads | `match_source.rejected`; the upload functions |
| 0011 invitation requests | `invitation_request`; `request_invitation(steam, persona)` for the API role |
| 0012 Untraded Rating | `metric_wide_current.untraded` |
| 0013 blinded bots | `blind.victim` nullable |
| 0014 other findings | `advice.priority` from 1, no upper bound |
| 0015 reference spread | `play_session_metric.reference_p10`, `reference_p90`; `level_reference.p10`, `p90` |
| 0016 teams | `team_invitation`; `workspace.created_by` optional for a team; team slug and one roster per team; sessions, advice and aggregates private to their player; `has_permission` and the team functions (ADR 0012) |
| 0017 team access reason | `access_reason` gains `team` |
| 0018 team uploads | `ingest_source.workspace_id` (a team's own upload source; `user_id` optional), `upload_sender`; row-level security on `match_source`; the team upload functions; a deleted team's matches queued for deletion (ADR 0012) |
| 0019 team review | `review_comment`, `review_tag`, `review_playlist`, `review_playlist_round`; `review_readable` and the review functions (ADR 0012) |
| 0020 team metrics | `team_metric_value` (counts per side of a match, `untraded.metrics.team`); `metric_definition.kind` gains `team` |
| 0021 matches read | `visible_match` counts only the workspaces whose role grants `matches.read` (ADR 0012) |
| 0022 team clips | `team_clip`, `team_clip_sent`; the permission `stratbook.edit` (coaches); the clip functions; a deleted clip's files queued for deletion |
| 0023 open sign-up | `open_auth_session` may open sign-up, with a cap on accounts; `signup_accounts` |
| 0024 fair queue | `job.queued_since`; `job_default_priority`, `job_rank` and the trigger that ranks a new job |
| 0025 team side | `workspace_match.our_team`; `admin_delete_team`; `workspace_match` read by the members of its workspace only |
| 0026 FACEIT links | `extension_token`, `upload_faceit`; the functions of the browser extension |
| 0028 team roles | the permission `roles.manage` and the role functions; on `workspace_role`, writing takes reading (a check) and one name per team whatever the case (a unique index); `team_invitation.role_id` optional (a deleted role's links stay, without one) (ADR 0012) |
| 0029 team stratbook | `team_lineup`, `team_strat`, `team_strat_step`, `team_exec`, `team_exec_task`; the stratbook functions (ADR 0012) |
| 0032 FACEIT levels | `faceit_match_check` (a FACEIT match against FACEIT's statistics), `match_player.faceit_elo` and `faceit_elo_at` (hidden from the API), `faceit_elo` (the worker's cache of FACEIT's answers), `my_faceit_elo()`; `habits_setting.mode` and `faceit_band` (ADR 0014) |
| 0030 team Discord | `team_discord`, `team_discord_message`, `team_discord_removal`, `team_discord_call`; the permission `discord.manage` (coaches); the functions of a team's Discord link; a deleted team's messages queued for deletion in Discord (ADR 0012) |
| 0034 demo requests | `demo_request` (a Valve match whose demo is asked for again, with its sealed share code); `next_demo_ask()`, the schedule |
| 0035 FACEIT lobby | functions only: `my_faceit_imports()` also gives the confirmed matches of the player's list, whoever sent them; `uploads_left` (what the daily limit counts, internal), `my_uploads_left`, `team_uploads_left`; `queue_my_team_access()` also queues the job for a player who no longer consents, in a team or not |
| 0036 sign-up counts | `signup_count` (a total per day and step before an account: no row stands for a visit); `count_signup_step()`, the API's only way to it |
| 0039 notification test | `notification_test` (the test message a player sends themselves, and how it went); `ask_notification_test()`, which queues it (`notify_test`) |
| 0042 match followers | `match_follower` (the other followed players of a match not analysed yet, each with its sealed share code); `hand_over_match()`, which gives the match to one of them when its player leaves |
| 0040 extension mark | function only: `my_extension_token()` also gives `mark`, a digest of the token's hash that the site hands to the extension to check that both hold the same link |
| 0037 team agreement | `team_agreement`; `membership.agreed_version` and `membership.active` (set by a trigger); `my_workspaces`, `agreed_players`, `agree_to_team`; every access function counts active memberships only; joining again takes an invitation link made since the departure (ADR 0012) |

## Tenancy and players

```mermaid
erDiagram
    app_user ||--o{ workspace : created
    app_user ||--o{ membership : "belongs to"
    workspace ||--o{ membership : has
    workspace ||--o{ workspace_role : defines
    workspace_role ||--o{ membership : grants
    workspace ||--o{ workspace_player : follows
    player ||--o{ workspace_player : "followed in"
    workspace ||--o{ roster : has
    roster ||--o{ roster_member : lists
    player ||--o{ roster_member : "is in"
    app_user |o..o| player : "same steam_id"
    app_user |o--o{ invitation : invited
    app_user ||--o{ consent : gives
    app_user ||--o{ team_agreement : gives
    workspace ||--o{ team_agreement : "is agreed to"
    app_user ||--o{ auth_session : "signs in with"
    app_user ||--o| extension_token : "links the extension with"
    workspace ||--o{ team_invitation : invites
    workspace_role ||--o{ team_invitation : "joins as"

    app_user {
        uuid id PK
        bigint steam_id UK
        text display_name
        text locale "default en"
        timestamptz created_at
        timestamptz deleted_at "soft delete"
    }
    player {
        bigint steam_id PK
        text last_name
        timestamptz first_seen_at
        boolean benchmark_opt_out
    }
    workspace {
        uuid id PK
        enum kind "personal | team"
        text name
        citext slug UK
        text plan "default free"
        uuid created_by FK "personal only; set null"
        timestamptz created_at
    }
    workspace_role {
        uuid id PK
        uuid workspace_id FK "unique with name, whatever the case"
        text name
        text_array permissions "writing takes matches.read"
    }
    membership {
        uuid workspace_id PK, FK
        uuid user_id PK, FK
        uuid role_id FK
        timestamptz joined_at
        text agreed_version "null: a team not agreed to yet"
        boolean active "personal, or agreed to; set by a trigger"
    }
    workspace_player {
        uuid workspace_id PK, FK
        bigint steam_id PK, FK
        boolean share_solo
        timestamptz added_at
    }
    roster {
        uuid id PK
        uuid workspace_id FK
        text name
        boolean active
    }
    roster_member {
        uuid roster_id PK, FK
        bigint steam_id PK, FK
        date valid_from PK
        date valid_to
        enum role "starter | standin"
    }
    invitation {
        bigint steam_id PK
        text display_name
        uuid invited_by FK "set null"
        timestamptz created_at
        timestamptz accepted_at "first sign-in"
    }
    invitation_request {
        bigint steam_id PK
        text persona_name "public Steam name, if read"
        timestamptz requested_at
    }
    consent {
        bigint id PK "identity"
        uuid user_id FK
        text text_version
        boolean analysis
        boolean research_corpus "only with analysis"
        timestamptz recorded_at
        text recorded_by
    }
    team_agreement {
        bigint id PK "identity"
        uuid user_id FK "cascade"
        uuid workspace_id FK "cascade"
        text text_version
        boolean accepted "false: left or removed"
        timestamptz recorded_at
        text recorded_by
    }
    auth_session {
        bytea token_hash PK "sha256 of the cookie token"
        uuid user_id FK
        timestamptz created_at
        timestamptz last_seen_at
        timestamptz expires_at
    }
    extension_token {
        uuid user_id PK, FK "one per user; cascade"
        bytea token_hash UK "sha256 of the token"
        timestamptz created_at
        timestamptz last_used_at
    }
    signup_count {
        date day PK "UTC; tied to no account"
        text step PK "landing, demo, steam, back_new, back_known"
        integer total "1 to 10000"
    }
    team_invitation {
        uuid id PK
        uuid workspace_id FK
        bytea token_hash UK "sha256 of the link's token"
        uuid role_id FK "never with *; null once the role is deleted"
        smallint max_uses "1 to 20"
        smallint uses "joined"
        smallint signups "accounts opened"
        uuid created_by FK "set null"
        timestamptz created_at
        timestamptz expires_at "7 days"
        timestamptz revoked_at
    }
```

- `consent` is never updated: a player's consent is their latest row, which the view `consent_current` (`user_id`, `text_version`, `analysis`, `research_corpus`, `recorded_at`) returns.
- `team_agreement` is never updated either: one row per agreement to a team's text and per departure. The agreement in force is on the membership (`agreed_version`), written with it in one transaction.
- An invited Steam account becomes a user, with a personal workspace (slug `u-{steam_id}`) and an `owner` role (`*`), at its first sign-in (`open_auth_session`); so does a new account that signs in with a valid team invitation link (each counts against the link's uses).
- A team (ADR 0012) has no `created_by`, a slug `[a-z0-9-]{3,32}` never of the form `u-<digits>`, one roster, and default roles `owner` (`*`), `coach`, `player`, `viewer`. A member's role belongs to their workspace (`(role_id, workspace_id)` foreign key). Its members are followed players (`workspace_player`, which holds their own `share_solo`); a player is on its roster once at a time (closed rows are the history).

## Ingestion and matches

```mermaid
erDiagram
    app_user ||--o{ ingest_source : owns
    match ||--o{ match_source : "arrived through"
    ingest_source |o--o{ match_source : brought
    match ||--o| demo_request : "demo asked for again"
    ingest_source ||--o{ demo_request : "with its code"
    match ||--o{ match_follower : "found by others too"
    ingest_source ||--o{ match_follower : "with its code"
    match ||--o{ match_player : has
    player ||--o{ match_player : "played in"
    workspace ||--o{ workspace_match : sees
    match ||--o{ workspace_match : "seen by"
    match ||--o| faceit_match_check : "checked against FACEIT"
    player ||--o| faceit_elo : "ELO read from FACEIT"

    ingest_source {
        uuid id PK
        uuid user_id FK "or workspace_id"
        uuid workspace_id FK "a team's upload source"
        enum kind "valve_bot | renown | upload | url | scrim_webhook | faceit_extension | faceit_api"
        jsonb config "non-secret settings"
        bytea secret "encrypted by the application"
        boolean enabled
        timestamptz last_success_at
        text last_error
        timestamptz created_at
    }
    match {
        uuid id PK
        char64 sha256 UK "decompressed demo, null until downloaded"
        enum mode "premier | faceit | esea | scrim | pro"
        enum status "pending | downloading | parsing | ready | failed | unavailable"
        timestamptz played_at
        timestamptz ended_at
        text map
        text game_build
        real tickrate
        smallint rounds_played
        smallint first_round
        smallint score_a
        smallint score_b
        text team_a_name
        text team_b_name
        text schema_version "canonical schema"
        text parser_version
        text_array unavailable
        text demo_key "store key of the raw demo"
        timestamptz demo_deleted_at "retention"
        text parquet_prefix "matches/{id}"
        text error
        timestamptz created_at
        timestamptz parsed_at
    }
    demo_request {
        uuid match_id PK, FK
        uuid source_id FK
        bytea sealed_code "encrypted by the application"
        boolean check_player "the player must be in it"
        boolean unanswered "asked after the others"
        smallint asks
        timestamptz found_at "given up 48 h later"
        timestamptz next_ask_at "null while a link is tried"
    }
    match_follower {
        uuid id PK
        uuid match_id FK
        uuid source_id FK
        bytea sealed_code "encrypted by the application"
        boolean check_player "the player must be in it"
        timestamptz found_at
    }
    match_source {
        enum kind PK "ingest_kind"
        text external_id PK
        uuid match_id FK
        uuid source_id FK "set null"
        timestamptz received_at
        text rejected "why an upload was refused"
    }
    match_player {
        uuid match_id PK, FK
        bigint steam_id PK, FK
        char1 team "A | B"
        text name "in that match"
        smallint rounds_on_team
        integer rank
        integer faceit_elo "verified FACEIT match; API cannot read"
        timestamptz faceit_elo_at
    }
    faceit_match_check {
        uuid match_id PK, FK
        text faceit_id "null: not known"
        boolean verified
        text reason "first disagreement"
        timestamptz checked_at
    }
    faceit_elo {
        bigint steam_id PK, FK
        integer elo "null: no FACEIT CS2 account"
        timestamptz read_at "asked again after a day"
    }
    workspace_match {
        uuid workspace_id PK, FK
        uuid match_id PK, FK
        enum reason "own | shared | team | roster"
        char1 our_team "the team's side"
    }
    upload_sender {
        enum kind PK, FK "upload"
        text external_id PK, FK "the team's upload"
        uuid user_id FK "who sent it; cascade"
    }
    upload_faceit {
        enum kind PK, FK "upload"
        text external_id PK, FK "the player's upload"
        uuid user_id FK "cascade"
        text faceit_id "the FACEIT match"
        smallint map "its demo, from 1"
        timestamptz fetch_until "being downloaded; null once settled"
    }
```

`match_source.rejected` is a stable code: `not_a_demo`, `corrupt`, `too_large`, `unsupported_mode`, `not_a_player`, `not_enough_roster` (a team's upload: fewer than 3 players of its roster on the date of the match on the same side), `roster_not_agreed` (3 did, and fewer than 3 of them agreed to the team), `expired` and `download_failed` (a FACEIT link).

## Canonical events and the round model

Copies of the Parquet tables useful in SQL ([canonical tables](../canonical-tables.md), schema 1.1, and `round_player` of the [round model](../round-model.md)). Shots, grenade paths, bomb events, inventory changes, player ticks and the other derived tables stay in Parquet only.

```mermaid
erDiagram
    match ||--o{ round : has
    match ||--o{ kill : has
    match ||--o{ damage : has
    match ||--o{ blind : has
    match ||--o{ grenade : has
    match ||--o{ economy : has
    match ||--o{ round_player : has
    player |o..o{ kill : "attacker, victim, assister"
    player ||..o{ round_player : "steam_id"

    round {
        uuid match_id PK, FK
        smallint round PK
        integer start_tick
        integer freeze_end_tick
        integer end_tick
        integer official_end_tick
        text winner_side "CT | T"
        char1 winner_team "A | B"
        text reason
        char1 ct_team
        smallint score_a
        smallint score_b
        boolean is_overtime
        integer bomb_planted_tick
        char1 bomb_site
        bigint bomb_planter
        integer bomb_defused_tick
        integer bomb_exploded_tick
    }
    kill {
        uuid match_id PK, FK
        integer tick PK
        smallint seq PK "order on the same tick"
        smallint round
        bigint attacker
        bigint victim "null for a bot nobody controls"
        boolean victim_bot
        bigint assister
        boolean flash_assist
        text weapon
        boolean headshot
        boolean wallbang
        boolean through_smoke
        boolean attacker_blind
        text attacker_side
        text victim_side
        boolean is_team_kill
        boolean is_suicide
        real attacker_x
        real attacker_y
        real attacker_z
        real victim_x
        real victim_y
        real victim_z
        text attacker_place
        text victim_place
    }
    damage {
        uuid match_id PK, FK
        integer tick PK
        smallint seq PK
        smallint round
        bigint attacker
        bigint victim
        text weapon
        smallint hitgroup
        smallint damage "health lost (capped)"
        smallint dmg_armor
        boolean is_team_damage
        integer grenade_id
    }
    blind {
        uuid match_id PK, FK
        integer tick PK
        smallint seq PK
        smallint round
        bigint victim "null for a bot nobody controls"
        bigint flasher
        integer grenade_id
        real duration
        boolean is_teammate
        boolean is_self
    }
    grenade {
        uuid match_id PK, FK
        integer grenade_id PK
        smallint round
        bigint thrower
        text side
        text type
        integer throw_tick
        real throw_x
        real throw_y
        real throw_z
        integer detonate_tick
        real detonate_x
        real detonate_y
        real detonate_z
        integer end_tick
    }
    economy {
        uuid match_id PK, FK
        smallint round PK
        bigint steam_id PK
        text side
        integer money_start
        integer spent
        integer equip_value
        integer round_start_equip_value
        smallint armor
        boolean has_helmet
        boolean has_defuser
    }
    round_player {
        uuid match_id PK, FK
        smallint round PK
        bigint steam_id PK
        char1 team
        text side
        smallint kills
        smallint deaths
        smallint assists
        smallint flash_assists
        integer damage
        boolean survived
        integer death_tick
        real death_trade_delay_s
        boolean opening_kill
        boolean opening_death
        text setup_place
        boolean team_won
        text buy_type "the team's, from team_round"
    }
```

`damage`, `blind`, `grenade` and `economy` also name their players by Steam id, without a constraint, like `kill`.

## Metrics, sessions and advice

```mermaid
erDiagram
    match ||--o{ metric_value : has
    match ||--o{ metric_table_value : has
    match ||--o{ team_metric_value : has
    metric_definition ||--o{ metric_value : versions
    metric_definition ||--o{ metric_table_value : versions
    metric_definition ||--o{ team_metric_value : versions
    metric_definition ||--o{ metric_aggregate : versions
    metric_definition ||--o| metric_current : "current version"
    metric_definition ||--o{ level_reference : versions
    metric_definition ||--o{ play_session_metric : versions
    player ||..o{ metric_value : "steam_id"
    player ||..o{ metric_aggregate : "aggregated for"
    player ||--o{ play_session : plays
    play_session ||--o{ play_session_match : groups
    match ||--o{ play_session_match : "is in"
    play_session ||--o{ play_session_metric : reports
    play_session |o--o{ advice : "priorities of"
    workspace ||--o{ advice : "shown in"
    player ||..o{ advice : receives
    advice ||--o{ advice_feedback : gets
    app_user ||--o{ advice_feedback : votes

    metric_definition {
        text metric_id PK
        text version PK
        text name
        text unit
        text kind "value | table"
        jsonb params "defaults"
        text doc
        text better "higher | lower | neutral"
        text_array cases "what a rate stands on"
        boolean signed "can be negative"
        timestamptz created_at
    }
    metric_current {
        text metric_id PK, FK
        text version FK
    }
    metric_value {
        uuid match_id PK, FK
        bigint steam_id PK
        enum scope PK "match | ct | t"
        text metric_id PK, FK
        text version PK, FK
        text params_hash PK "default for the defaults"
        double value "null when undefined"
        timestamptz computed_at
    }
    metric_table_value {
        uuid match_id PK, FK
        bigint steam_id PK
        text metric_id PK, FK
        text version PK, FK
        text params_hash PK
        jsonb rows
        timestamptz computed_at
    }
    team_metric_value {
        uuid match_id PK, FK
        char team PK
        text metric_id PK, FK
        text version PK, FK
        text params_hash PK
        text key PK
        text sub_key PK
        int cases
        int hits
        timestamptz computed_at
    }
    metric_aggregate {
        bigint steam_id PK
        text selection_hash PK
        jsonb selection
        text metric_id PK, FK
        text version PK, FK
        text params_hash PK
        double value
        integer matches
        integer rounds
        timestamptz computed_at
    }
    level_reference {
        enum mode PK "match_mode"
        integer band_low PK
        integer band_high "exclusive"
        integer used_low "ratings pooled"
        integer used_high
        text metric_id PK, FK
        text version PK, FK
        text basis "value | per_round"
        double value
        double p10 "10th percentile of per-match values"
        double p90
        integer player_matches
        integer players
        integer rounds
        timestamptz computed_at
    }
    play_session {
        uuid id PK
        bigint steam_id FK "unique with started_at"
        timestamptz started_at
        timestamptz ended_at
        smallint matches
        integer rounds
        date reference_from
        date reference_to
        integer reference_matches
        integer reference_rounds
        boolean enough "reference shown"
        text reference_kind "self | level | none"
        integer reference_level_low
        integer reference_level_high
        jsonb params "window_days, min_matches, min_rounds"
        timestamptz computed_at
    }
    play_session_match {
        uuid session_id PK, FK
        uuid match_id PK, FK
    }
    play_session_metric {
        uuid session_id PK, FK
        text metric_id PK, FK
        text version PK, FK
        text basis "value | per_round"
        double session
        double reference "null when not enough"
        double delta
        double reference_p10 "10th percentile of per-match values"
        double reference_p90
    }
    advice {
        uuid id PK
        bigint steam_id
        uuid workspace_id FK
        uuid session_id FK "cascade"
        timestamptz session_from
        timestamptz session_to
        text rule_id
        text rule_version
        smallint priority "1 to 3, then other findings from 4"
        text message_key "i18n key"
        jsonb message_args
        jsonb evidence "rounds and values"
        double cost
        integer events
        integer rounds_touched
        integer rounds_lost
        timestamptz created_at
    }
    advice_feedback {
        uuid advice_id PK, FK
        uuid user_id PK, FK
        smallint vote "-1 | 1"
        text comment
        timestamptz created_at
    }
```

- `metric_wide_current` is a view of the current values (`metric_current`, default parameters), one row per match, player and scope: `kills`, `deaths`, `adr`, `kast`, `hltv1`, `untraded_deaths`, `untraded` (0012). It runs with the caller's rights (`security_invoker`).
- A **play session** groups a player's matches while there is at most one hour between the end of one and the start of the next. Its report compares it with the player's own 30 days before (`reference_kind` `self`), else with a level (`level`, from `level_reference`: anonymous aggregates of a rating band), else nothing (`none`).

## Team review

```mermaid
erDiagram
    workspace ||--o{ review_comment : reviews
    match ||--o{ review_comment : "is commented"
    app_user |o--o{ review_comment : "wrote (null once erased)"
    workspace ||--o{ review_tag : tags
    match ||--o{ review_tag : "is tagged"
    workspace ||--o{ review_playlist : keeps
    review_playlist ||--o{ review_playlist_round : holds
    match ||--o{ review_playlist_round : "is in"

    review_comment {
        uuid id PK
        uuid workspace_id FK "a team"
        uuid match_id FK
        smallint round "1 to 99"
        integer tick "optional, within the round"
        text body "1 to 2000 characters"
        uuid author_id FK "null once erased"
        text author_name "as written; null with author_id"
        timestamptz created_at
        timestamptz edited_at
    }
    review_tag {
        uuid workspace_id FK
        uuid match_id FK
        smallint round
        text label "1 to 32; unique per round, any case"
        timestamptz created_at
    }
    review_playlist {
        uuid id PK
        uuid workspace_id FK
        text name "1 to 80"
        text description "0 to 280"
        timestamptz created_at
        timestamptz updated_at
    }
    review_playlist_round {
        uuid playlist_id PK, FK
        uuid workspace_id FK "the playlist's"
        uuid match_id PK, FK
        smallint round PK
        integer seq "order"
        timestamptz added_at
    }
```

- The review refers to a match and a round number, not to `round` rows (a reanalysis rewrites them): it goes with its match or its team, and survives a reanalysis.
- A comment keeps its author's name as written (refreshed when they edit it), so it stays signed once they leave the team. The erasure clears the author and the name together; a check refuses one without the other.

## Team clips

```mermaid
erDiagram
    workspace ||--o{ team_clip : keeps
    app_user |o--o{ team_clip : "sent (null once erased)"
    workspace ||--o{ team_clip_sent : "sent today"

    team_clip {
        uuid id PK
        uuid workspace_id FK "a team"
        text status "pending | ready | rejected"
        text container "mp4 | webm"
        bigint size_bytes
        text video_key "clips/{team}/{clip}.mp4"
        text thumb_key "clips/{team}/{clip}.jpg"
        text uploader_name "null once erased"
    }
```

- A member who reads the team's matches (`matches.read`) reads its clips; `stratbook.edit` (with `matches.read`) sends and deletes them (`add_team_clip`, `delete_team_clip`). The files are in the clip store, never in the database.
- `team_clip_sent` counts a team's uploads of the last day, deleted clips included, so that deleting gives nothing back to the day's quota; the API role does not read it.
- Deleting clip rows (a member, the team's deletion) queues a `delete_clip_files` job with their keys (trigger `team_clip_files_gone`).

## Team stratbook

```mermaid
erDiagram
    workspace ||--o{ team_lineup : keeps
    workspace ||--o{ team_strat : keeps
    workspace ||--o{ team_exec : keeps
    team_strat ||--o{ team_strat_step : "has, in order"
    team_exec ||--o{ team_exec_task : "has, in order"
    team_lineup |o--o{ team_exec_task : "is thrown by (null once gone)"
    team_clip |o--o| team_lineup : "shows (one element per clip)"
    team_clip |o--o| team_strat : shows
    team_clip |o--o| team_exec : shows
    app_user |o--o{ team_lineup : "wrote (null once erased)"
    app_user |o--o{ team_strat : "wrote (null once erased)"
    app_user |o--o{ team_exec : "wrote (null once erased)"
    app_user |o--o{ team_strat_step : "is given (null once erased)"
    app_user |o--o{ team_exec_task : "is given (null once erased)"

    team_lineup {
        uuid id PK
        uuid workspace_id FK "a team"
        text map
        text side "T | CT"
        text site "A | B | mid"
        text grenade "smoke | flash | molotov | he"
        text throw "stand | jump | run | walk | runjump"
        text title
        text from_text
        text aim_text
        text setpos "the console command, checked"
        uuid clip_id FK
        text video_url "https only, checked"
        uuid author_id FK
        text author_name "null once erased"
        timestamptz created_at
        timestamptz updated_at
    }
    team_strat {
        uuid id PK
        uuid workspace_id FK "a team"
        text map
        text side
        text kind "default | pistol | eco | antieco | force | retake"
        text title
        text notes
        text_array tags "8 at most"
        uuid clip_id FK
        text video_url
        uuid author_id FK
        text author_name
        timestamptz created_at
        timestamptz updated_at
    }
    team_strat_step {
        uuid strat_id PK
        uuid workspace_id FK "with strat_id"
        smallint seq PK "1 to 12"
        text who_role "a role in the game, or"
        uuid who_user FK "a player, or neither: the team"
        text who_name "null once erased"
        text body
    }
    team_exec {
        uuid id PK
        uuid workspace_id FK "a team"
        text map
        text side
        text site
        text title
        text timing
        text_array steps "12 at most"
        text notes
        uuid clip_id FK
        text video_url
        uuid author_id FK
        text author_name
        timestamptz created_at
        timestamptz updated_at
    }
    team_exec_task {
        uuid exec_id PK
        uuid workspace_id FK "with exec_id"
        smallint seq PK "1 to 12"
        text who_role
        uuid who_user FK
        text who_name
        text body
        uuid lineup_id FK "same team and map"
    }
```

- A member who reads the team's matches (`matches.read`) reads its stratbook; `stratbook.edit` (with `matches.read`) writes it, one whole element at a time (`save_team_lineup`, `save_team_strat`, `save_team_exec` and their `delete_`), under the team's row lock: 300 lineups, 150 strats and 150 execs per team.
- Steps and tasks are rows because they refer to a player and to a lineup; tags and an exec's plain steps are text arrays.
- A clip is carried by one element at most (a unique index per table, and the functions across the three); deleting the element or changing its clip deletes the clip row, whose files go by `team_clip_files_gone`.
- The erasure clears an author and their name together, and a step's player and their name; checks refuse one without the other.

## Team Discord report

```mermaid
erDiagram
    workspace ||--o| team_discord : "is linked by"
    team_discord ||--o{ team_discord_message : "published"
    workspace ||--o{ team_discord_call : "counts"
    team_discord {
        uuid workspace_id PK "a team"
        bytea webhook_sealed "the webhook's address, sealed"
        text webhook_id "its numeric part, no secret"
        text mode "match | evening"
        text locale "fr | en"
        uuid linked_by FK "null once erased"
        timestamptz linked_at "nothing played before is published"
        timestamptz last_posted_at
        text last_error "webhook_gone | webhook_unusable | discord_unreachable"
        timestamptz last_error_at
    }
    team_discord_message {
        bigint id PK "identity"
        uuid workspace_id FK "the link"
        text webhook_id "the webhook that published it"
        text message_id "Discord's"
        uuid_array match_ids "none: a test message"
        timestamptz posted_at
    }
    team_discord_removal {
        bigint id PK "identity"
        uuid workspace_id "no key: the team may be gone"
        bytea webhook_sealed
        text_array message_ids "left to delete in Discord"
        timestamptz requested_at
    }
    team_discord_call {
        uuid workspace_id FK "a team"
        timestamptz called_at
    }
```

- The API role has no privilege on these tables: it reads a link's state, without the address, through `team_discord_state` (a member with `matches.read`), and the sealed address only through `team_discord_secret` (`discord.manage`).
- A match is in one message at most (`match_ids`): the worker publishes what no message holds yet, played after `linked_at` and in the last 24 hours.
- Removing the link, or deleting the team, moves the sealed address and the messages' ids to `team_discord_removal` and queues a `discord_remove` job; the row goes once the worker has deleted the messages in Discord.
- `team_discord_call` counts the links and tests of the last hour (10 a team): each makes the API call Discord.

## Job queue

```mermaid
erDiagram
    job {
        bigint id PK "identity"
        text kind "download | ingest_upload | parse | session | erase_player | ingest_clip | delete_clip_files | ..."
        jsonb payload
        enum status "queued | running | done | failed | dead"
        smallint priority
        smallint attempts
        smallint max_attempts "default 5"
        timestamptz run_at
        text locked_by
        timestamptz locked_at
        text last_error
        timestamptz created_at
        timestamptz finished_at
    }
```

`job` has no relationships. Inserting a queued job notifies the channel `job_{kind}` (trigger `job_queued`).

## Row-level security and the API role

The API runs each transaction as `untraded_api` (no `BYPASSRLS`) with `app.user_id` set to the signed-in user. The services' own role (worker, collector, migrations) bypasses row-level security.

| Rows visible to `untraded_api` | Tables |
|---|---|
| a match one of the user's workspaces sees, where their role grants `matches.read` (`visible_match`, migration 0021) | `match`, `match_player` (never `faceit_elo`, `faceit_elo_at`), `faceit_match_check`, `round`, `kill`, `damage`, `blind`, `grenade`, `economy`, `round_player`, `metric_value`, `metric_table_value`, `team_metric_value`, `workspace_match`, `match_source` |
| through such a match, or a player followed by one of the user's workspaces (`visible_player`) | `player` |
| the user's workspaces (`is_member`: a team only once they agreed to it) | `workspace`, `membership`, `workspace_role`, `workspace_player`, `roster`, `roster_member` |
| the user's own player only (`own_player`), whichever workspace follows them | `play_session`, `play_session_match`, `play_session_metric`, `metric_aggregate`, `advice` (and one of the user's workspaces) |
| the teams where the user may manage members (`has_permission`) | `team_invitation` (never `token_hash`) |
| a team the user reads the matches of (`matches.read`), for a match the team itself sees (`review_readable`) | `review_comment`, `review_tag`, `review_playlist_round`; `review_playlist` (the team only) |
| the teams whose matches the user reads (`matches.read`) | `team_clip`, `team_lineup`, `team_strat`, `team_strat_step`, `team_exec`, `team_exec_task` |
| the user's own rows | `ingest_source`, `advice_feedback`, `consent`, `notification_test`, `team_agreement`; `app_user` (and the users they share a workspace with) |
| none (functions only) | `auth_session`, `upload_sender`, `team_clip_sent`, `extension_token`, `upload_faceit`, `faceit_elo`, `demo_request` and `match_follower` (the services only), `signup_count` |
| no row-level security | `metric_definition`, `metric_current`, `level_reference`, `invitation`, `invitation_request`, `job` |

- `untraded_api` reads every table and view of migrations 0001 and 0002 except `auth_session`, `ingest_source` and `job`, plus `level_reference`, `consent` and `consent_current`; it has no grant on `invitation`. It writes only `advice_feedback` (the user's own votes) and `consent` (insert), and otherwise goes through `SECURITY DEFINER` functions:
  - sign-in: `open_auth_session`, `auth_session_user`, `close_auth_session`;
  - the steps before an account (0036): `count_signup_step` (one more in the day's total, nothing about who);
  - the player's Steam codes: `my_source`, `set_my_source`, `pause_my_sources` (the API never reads a secret);
  - erasure: `request_my_erasure` (`request_erasure`, for any Steam id, is not granted to it); both mark the account deleted, pause its sources, close its sessions, drop a pending invitation and queue an `erase_player` job;
  - uploads: `my_upload_refusal`, `my_uploads_left` and `team_uploads_left` (0035), `add_my_upload` (a pending `match`, its `match_source` and an `ingest_upload` job), `my_uploads`;
  - the browser extension (0026): `set_my_extension_token`, `my_extension_token` (with the link's `mark` since 0040, never the hash), `drop_my_extension_token`, `extension_token_user`; `begin_my_faceit_link` (an upload being downloaded, with the limits of an upload), `finish_my_faceit_link` (then an `ingest_upload` job), `fail_my_faceit_link`, `my_faceit_link`, `settle_faceit_links`; `my_faceit_imports`, `note_my_faceit_upload`;
  - notifications (0039): `ask_notification_test` (the channel must be on, one test at a time, so many an hour), with the `UT001` refusals of the teams;
  - teams (0016, ADR 0012), each checking the caller's permission and raising a stable code with SQLSTATE `UT001`: `has_permission`, `my_permissions`, `rename_team`, `delete_team`, `set_member_role`, `remove_member`, `transfer_team_ownership`, `create_team_invitation`, `revoke_team_invitation`, `team_invitation_preview`, `accept_team_invitation`, `set_roster_member`, `remove_roster_member`, `set_my_share_solo`, `queue_my_team_access`, `leave_my_teams` (a withdrawn consent leaves every team and its roster's history; the last owner is refused). A member who has not agreed to the team (0037) is refused by all but `my_workspaces`, `agree_to_team`, leaving (`remove_member` on themself), stopping to share their solo matches (`set_my_share_solo`) and, for the owner, `delete_team`; `agreed_players` lists the players a team's pages may name. `create_team` is for the admin routes only (the services' role). `request_erasure` refuses a team's owner (`owner_must_hand_over`) before closing anything.
  - team review (0019): `add_review_comment`, `edit_review_comment` (its author only), `delete_review_comment` (its author, or `review.manage`), `set_review_tags`, `create_review_playlist`, `update_review_playlist`, `delete_review_playlist`, `add_review_playlist_round`, `remove_review_playlist_round`, `order_review_playlist`; each checks the team sees the match and the limits, with the same `UT001` refusals.
  - a team's own roles (0028): `create_team_role`, `update_team_role`, `delete_team_role`; `roles.manage`, no permission the caller lacks, no role stronger than theirs, never their own nor the owner's, with the same `UT001` refusals.
  - team clips (0022): `team_clip_refusal`, `add_team_clip` (a pending clip, the day's count and an `ingest_clip` job), `delete_team_clip`; `stratbook.edit` and the quotas, with the same `UT001` refusals.
  - team stratbook (0029): `save_team_lineup`, `delete_team_lineup`, `save_team_strat`, `delete_team_strat`, `save_team_exec`, `delete_team_exec`; `stratbook.edit`, the texts, the caps, who a step is for and which clip an element carries, with the same `UT001` refusals. `team_stratbook_maps` lists the maps a stratbook covers.
  - a team's Discord link (0030): `team_discord_state` (read, `matches.read`), `link_team_discord`, `count_team_discord_call`, `team_discord_secret`, `team_discord_tested`, `unlink_team_discord`; `discord.manage`, with the same `UT001` refusals.
