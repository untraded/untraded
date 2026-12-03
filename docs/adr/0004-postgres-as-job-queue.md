# 0004. PostgreSQL as the job queue

- Status: Accepted
- Date: 2026-10-13

## Context

The Node collector produces work (new demos) that Python workers consume. Self-hosters should run as few services as possible. Volumes are modest: a few hundred to a few thousand demos per day for the hosted version.

## Decision

- No Redis. Jobs live in a PostgreSQL `job` table (type, payload JSONB, status, attempts, run_at, locked_by, locked_at, last_error).
- Workers claim jobs with `SELECT … FOR UPDATE SKIP LOCKED`, and are woken by `LISTEN/NOTIFY`, with polling as a fallback.
- Retries use exponential backoff; jobs that keep failing are marked dead and stay visible.

## Consequences

- One service fewer to install, back up and monitor; the queue is inspectable with plain SQL.
- Both languages use the same table through SQL; there is no shared queue library.
- If throughput ever outgrows PostgreSQL, the queue sits behind a small interface and can be replaced.

## Update: priorities (migration 0024, 2026-12)

- Jobs get a priority from their match, filled in by a trigger (writers leave the default): **interactive** (10) for a match played less than 12 hours before Untraded learned of it, a demo someone sent, or a job about no match; **backfill** (0) for the rest, mostly a new player's past month. `parse` adds 1 and `session` 2, so a match is finished before the next one of its tier starts. The scale lives in `job_default_priority` only.
- Workers claim `ORDER BY job_rank(priority, queued_since) DESC, run_at`: one tier higher after 24 hours in the queue, a guard for an overloaded instance (a `parse` counts from its match's download, so aged downloads do not all pass their parses and pile raw demos on the disk), so the backfill never starves. The rank depends on the time, so no index gives the order; the partial index on queued jobs bounds the sort to the waiting jobs, which the collector's per-player limit (`MAX_MATCHES_IN_FLIGHT`) keeps to a few hundred.
