-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A fair job queue: a match just played, or a demo a player sent, is analysed before the past
-- month the collector brings for a new player (the backfill), instead of waiting behind it.
--
-- The scale, in one place (`job_default_priority`), as `job.priority`:
--
--   tier   10  interactive: what someone is waiting for. A match played less than 12 hours
--              before Untraded learned of it (`match.created_at`), a match with a live upload
--              (a player's or a team's), and every job that is not about a match (erasure, team
--              access, clips).
--           0  backfill: a match the collector found more than 12 hours after it was played (or
--              undated): a new player's past matches.
--   stage  +0  `download`, `ingest_upload`, and the jobs not about a match
--          +1  `parse`
--          +2  `session`
--
-- Every writer of the queue (the collector, the worker, the site's functions) leaves `priority`
-- at its default, 0, and the trigger below fills it in from the job's match. The tier is a
-- property of the match, not of the time of the insert: a match's `download`, `parse` and
-- `session` jobs all get the same one, however long the download took. Within a tier, a match's
-- later stages outrank the next match's download, so results arrive one match at a time.
-- A job inserted with another priority keeps it (an operator's override).
--
-- Ageing (`job_rank`): a job waiting for more than 24 hours ranks one tier higher, so the
-- backfill still progresses if interactive work never stops. It is a guard for an overloaded
-- instance, not part of the normal order: the collector's per-player limit
-- (`MAX_MATCHES_IN_FLIGHT`) bounds the backfill waiting (50 players x 5 matches x about 2 minutes
-- is about 9 hours of work), so below that a match just played always goes first. Once aged, a
-- backfill job ties with interactive ones and wins on its older `run_at`: it cannot be overtaken
-- forever. Workers claim `ORDER BY job_rank(priority, queued_since) DESC, run_at`.
-- `queued_since` is when the job was queued, except for a `parse`: when its match was (the
-- download's wait counts). Otherwise aged downloads would all pass the parses they produce, and
-- their raw demos would pile up on the disk.
--
-- Nothing is rewritten but the jobs still waiting, which are ranked like new ones (the new column
-- has a constant default: no table rewrite).

ALTER TABLE job ADD COLUMN queued_since timestamptz NOT NULL DEFAULT now();

CREATE FUNCTION job_default_priority(job_kind text, job_payload jsonb) RETURNS smallint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    match_ref text := job_payload ->> 'match_id';
    backfill boolean;
BEGIN
    IF match_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        SELECT (m.played_at IS NULL OR m.played_at < m.created_at - interval '12 hours')
               AND NOT EXISTS (
                   SELECT 1 FROM match_source ms
                   WHERE ms.match_id = m.id AND ms.kind = 'upload' AND ms.rejected IS NULL)
        INTO backfill
        FROM match m WHERE m.id = match_ref::uuid;
    END IF;
    -- A job about no match, or about a match gone meanwhile (it does nothing), is interactive.
    RETURN (CASE WHEN coalesce(backfill, false) THEN 0 ELSE 10 END
            + CASE job_kind WHEN 'parse' THEN 1 WHEN 'session' THEN 2 ELSE 0 END)::smallint;
END;
$$;

CREATE FUNCTION job_set_priority() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    match_ref text := NEW.payload ->> 'match_id';
BEGIN
    IF NEW.priority = 0 THEN
        NEW.priority := job_default_priority(NEW.kind, NEW.payload);
    END IF;
    IF NEW.kind = 'parse'
       AND match_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        -- Every parse is queued by its match's own download or upload: an old match parsed
        -- again through the queue would rank as aged at once.
        NEW.queued_since := coalesce(
            (SELECT least(m.created_at, NEW.queued_since) FROM match m
             WHERE m.id = match_ref::uuid),
            NEW.queued_since);
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER job_priority BEFORE INSERT ON job
    FOR EACH ROW EXECUTE FUNCTION job_set_priority();

-- The rank a worker claims by: the priority, one tier (10) higher after 24 hours in the queue.
-- Plain SQL, so the planner inlines it in the claim.
CREATE FUNCTION job_rank(job_priority smallint, queued_at timestamptz) RETURNS integer
LANGUAGE sql STABLE AS $$
    SELECT job_priority + CASE WHEN queued_at < now() - interval '24 hours' THEN 10 ELSE 0 END
$$;

REVOKE ALL ON FUNCTION job_default_priority(text, jsonb), job_set_priority() FROM PUBLIC;

-- The jobs waiting or running when this migration runs (all at 0) are ranked like new ones, and
-- wait since they were created. Done and dead jobs keep theirs (`retry-failed` brings one back
-- with its priority, waiting from then).
UPDATE job SET priority = job_default_priority(kind, payload), queued_since = created_at
WHERE status IN ('queued', 'running') AND priority = 0;
