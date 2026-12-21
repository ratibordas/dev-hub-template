---
name: backend-change-safety
description: Mandatory checks for backend implementation, debugging, refactoring and review. Verify API contracts, query cost, write concurrency, blocking DDL and dbt materializations against the actual engine, workload and rollout.
---

# Backend change safety

Apply to every backend task, including backend work inside a UI feature. Run the relevant checks before choosing an implementation and again on the final branch after merges or review fixes. Read-only reviews report findings; they do not authorize fixes or live operations.

Choose evidence by what the change can break. A permission-only change calls for a request through the real router. A contested write calls for two database connections. A schema change on a populated relation calls for an upgrade rehearsal with existing data. Read [PostgreSQL DDL decisions](references/postgres-ddl.md) when a migration, hook or generated statement touches a PostgreSQL relation. Read [dbt models and hooks](references/dbt.md) for dbt changes, including adapter macros used by many models. For another engine, identify its own DDL, isolation and recovery semantics.

## API and call-path check

Trace the entry point through service/use case, queries, queue workers and every caller affected by the change. Search existing routes, SDK/client methods and shared helpers before adding an endpoint or a parallel implementation. Reuse an existing authorized contract when it fits.

Verify endpoints against current authoritative implementation and versioned documentation: route, supported methods, request/response envelopes, pagination, errors, tenant/role guards and deployed version. An OpenAPI excerpt, remembered URL or successful response from an older stand is not enough. When a contract cannot be verified, identify the missing evidence rather than inventing a replacement endpoint. Recheck effective action/router permissions after merging a base branch.

Exercise the changed contract through its public entry point with a supported legacy request and the new request. For a changed authorization path, use synthetic tenants and assert both the returned result and the absence of unauthorized writes or enqueued jobs. For list endpoints, check the page boundary with equal sort values and a stable tie-breaker. For retryable writes, test replay after a lost response and verify the number of durable effects. Preserve the API's documented conflict, validation and retry semantics. [HTTP semantics](https://www.rfc-editor.org/rfc/rfc9110.html)

## Query and load check

For every touched backend operation, state the expected data size, request/job rate, simultaneous callers, replica count and connection-pool/time budgets from repository configuration or observed metrics. Mark unknowns and use an explicit bounded assumption for local checks.

Inspect query count and plans, N+1 calls, filter/join/order index use, pagination, batch size, whole-table scans, materialized result size and retry amplification. Include all callers of changed shared queries. Use representative existing-table sizes and selective/nonselective inputs; a tiny empty database is not performance evidence.

Capture the SQL emitted by the ORM with sensitive values redacted. Bind data values, and map dynamic sort or column identifiers through an allowlist. Compare one item with a representative full page to expose per-item queries. For a hot PostgreSQL read, compare before/after plans on the same representative fixture with current statistics. Record actual rows × loops for expensive nodes, buffers, disk spills and elapsed time. A sequential scan can be appropriate for a broad filter. Compare against the caller's measured or configured budget. Start with plain EXPLAIN for uncertain statements. EXPLAIN ANALYZE executes the statement, so exercise mutating statements only on an isolated, disposable target. [Reading PostgreSQL plans](https://www.postgresql.org/docs/16/using-explain.html)

For batched I/O, compare serial batch count, concurrency and per-item timeouts/retries with the caller's real HTTP/job/activity deadline. Per-item timeouts and a concurrency cap do not bound the whole job. Check both outage latency and the throughput needed to drain a backlog; when stopping new work, preserve durable pending items and let already-started external sends settle.

For an at-least-once job with side effects, test redelivery after the effect succeeds but before acknowledgement. Verify the durable deduplication key and its scope, or the provider's idempotency contract. If a remote timeout leaves the outcome unknown, specify how reconciliation discovers it before retry. Use the service's existing metrics to observe retries, oldest pending age and failed work without exposing payloads.

Run a proportionate proof: query-count regression, representative plan/timing, bounded workload or concurrent requests on an isolated database/stand. For shared writes, claims or migrations, exercise competing transactions and recovery. A constant-time guard-only fix can use focused regressions plus an explanation of unchanged query/load behavior; it does not need a synthetic benchmark. Distinguish static reasoning, measured results and unverified production assumptions. Production load generation requires explicit authorization and limits.

## Migrations and pre-deploy work

Inspect the actual database engine/version and migration runner: atomicity, ordering, journal/watermark semantics and deployment hooks. Test both a fresh database and upgrades from already-applied histories affected by branch merges/renumbering; preserve existing rows. Verify the complete resulting schema, not just migration exit status. Preserve merged/applied migration identities; use a forward repair for persistent histories. Reinitialize only explicitly disposable test databases within authorization.

Build new indexes on live tables with the engine's concurrent/online mechanism. PostgreSQL CREATE INDEX CONCURRENTLY must run outside a transaction; placing it in a migration file does not override an atomic runner. If the runner cannot support it, execute an authorized pre-deploy step separately and make deployment verify the exact index definition and validity before proceeding. IF NOT EXISTS alone does not prove an index is valid or correctly defined. Use the equivalent supported online mechanism for another engine.

Move blocking table rewrites and large backfills out of the application rollout transaction. Use additive schema, bounded resumable/idempotent batches, observed progress and compatibility with the old application. Complete and verify required data/schema preparation before deploying code that depends on it. Contract/destructive cleanup happens in a later compatible release. If an online change is impossible, prepare an explicit maintenance-window plan with its impact and obtain the necessary authorization.

Identify every target database/region, including separately released or self-hosted environments, and who runs each preparation step. Verify prerequisites before release. A prepared SQL/runbook is a pending release action, not an executed database change. This skill never grants production-write or destructive-action permission; use authorization already given for the task without asking again.

## Replicas and independently released clusters

Resolve actual write and read routes from service and deployment configuration. For each affected database identify the primary, read replicas, failover targets, replication mode and which jobs or endpoints use them. Separate application replica count (pool demand) from database replication (visibility and recovery). Record unknown topology as a verification gap. Where fresh reads are contractual, test a write followed immediately by a read through the application's normal routing with replica lag. Verify the existing primary-read or consistency mechanism if one is needed.

For physical PostgreSQL standbys, apply schema changes on the writer. Budget WAL generation, retained WAL/disk, replay delay and cancellations of long standby reads during DDL. Compare replay positions with a known post-change WAL position on the same timeline, then verify the expected schema and a representative read on each serving route. For native logical replication, plan schema compatibility separately on each subscriber; DDL is not propagated. Check apply errors and lag before releasing producers that depend on the new shape. Use the engine's own replication semantics for other stores. Derive pause/resume thresholds from the service's freshness and recovery budgets. [Hot standby](https://www.postgresql.org/docs/16/hot-standby.html) · [Logical replication restrictions](https://www.postgresql.org/docs/16/logical-replication-restrictions.html)

## Transaction and lock check

Draw the real transaction boundary, including ORM decorators, migration-runner wrapping, triggers and implicit commits. For each statement, identify table/row/advisory lock scope, acquisition order and lifetime until commit/rollback. Check concurrent readers/writers, deadlocks, lock waits and pool exhaustion at the expected load.

Name the invariant, e.g. one active assignment per tenant and item. Check the scope and NULL semantics of UNIQUE, FK and CHECK constraints against existing data before relying on them. For contested updates, use the simplest mechanism that enforces the invariant across processes, such as a scoped unique constraint, conditional update with an affected-row check, or row lock. In a two-connection test, synchronize both writers at the contested step, release them, and assert both callers' outcomes and the final committed rows. Where serialization failures are retried, retry the complete transaction within the caller's deadline and protect external effects from replay. [PostgreSQL transaction isolation](https://www.postgresql.org/docs/16/transaction-iso.html)

Idempotent DDL can still lock an already-correct schema: PostgreSQL ALTER TABLE ADD COLUMN IF NOT EXISTS acquires its table lock before checking the column. Verify no-op upgrades with a competing writer as well as upgrades that need the change. When only some histories require a repair, check the catalog before issuing DDL and retain race-safe checks inside the DDL branch.

Keep transactions short, scope locks to the tenant and rows being changed, and acquire locks in a consistent order. Keep provider/network calls outside lock-holding transactions where atomicity permits; preserve atomic business changes and audit. Avoid holding an earlier exclusive lock while a later scan/index/backfill runs. Use appropriate lock/statement timeouts, bounded retries and explicit rollback paths for the actual engine and operation. Verify risky locking behavior with two real database sessions, not ORM mocks alone.

## Completion evidence

Before calling the task ready, report concise evidence for:

- Existing API/helper reuse and the verified current contract.
- Query/load assumptions and checks actually run.
- Transaction boundaries and observed/expected contention.
- Fresh and existing-history migration checks, pre-deploy actions for every target and rollback compatibility.
- For replicated or staggered deployments, the status and evidence per cluster, what can ship independently, and the dependency behind each pending action.

For an unaffected category, explain why it is unaffected in one line. Name unresolved blockers and pending release actions; green app tests or a fresh-schema CI run do not cover them. Recheck these points after merges instead of carrying an earlier approval forward.

## Database references

Use documentation matching the installed engine/version. PostgreSQL examples:

- [CREATE INDEX, including concurrent builds and invalid indexes](https://www.postgresql.org/docs/16/sql-createindex.html).
- [Explicit locking and transaction lock lifetimes](https://www.postgresql.org/docs/16/explicit-locking.html).
