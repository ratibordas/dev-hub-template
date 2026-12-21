# Choosing a PostgreSQL DDL path

## Establish the lock budget before selecting the operation

Identify the exact schema, relation and partitions in each target database. Use catalog estimates first. For psql, supply `relation` as a schema-qualified relation name. An empty result needs investigation on that target.

```sql
SELECT c.oid::regclass AS relation, c.relkind, c.reltuples AS estimated_rows,
       pg_size_pretty(pg_table_size(c.oid)) AS table_size,
       pg_size_pretty(pg_indexes_size(c.oid)) AS indexes_size
FROM pg_class AS c
WHERE c.oid = to_regclass(:'relation');
```

A partitioned parent has no heap of its own. Inspect leaf sizes via `pg_partition_tree` and budget for the largest leaf and the total operation. Compare write rates during the intended window, longest transactions, service lock/time budgets, disk headroom and replica lag. Use metric deltas over a known interval for rates. Get candidate build or scan duration from a comparable populated rehearsal. Record estimate, observation period and source. No universal row count or GB threshold determines availability.

| Operation | What can block | Decision and verification |
|---|---|---|
| Add an index | Plain CREATE INDEX allows normal reads but conflicts with writers through transaction end. A short build can still wait behind an old transaction. | On a live relation with writers, use CREATE INDEX CONCURRENTLY. A plain build is appropriate on a new, still-private relation, or in an explicitly approved maintenance window that covers the measured wait and build. A small, busy table still needs the online path. Check whether the generated DDL targets a private replacement or the served table. |
| Add a foreign key or CHECK over existing rows | Immediate validation can scan a populated table while locks are held. An FK also takes locks on the referenced table. | Where supported by the installed version, add NOT VALID, fix historical violations, then VALIDATE CONSTRAINT separately. Check the lock on both sides, enforcement for new writes and the final validated catalog state. |
| SET NOT NULL, change a type, add a default | Work ranges from catalog updates to scans or heap rewrites. Even a metadata-only operation can need ACCESS EXCLUSIVE. | Inspect the actual expression and cast. On PostgreSQL 16, a validated CHECK proving non-null can let SET NOT NULL skip the scan. A volatile default can require a rewrite. If the lock budget is exceeded, add a compatible column, backfill in bounded batches, verify parity and switch consumers before cleanup. |
| Rename, swap, drop or no-op ALTER | A brief exclusive lock can queue behind old transactions and stall later traffic. Earlier locks can span all subsequent work in the same transaction. | Rehearse with a concurrent writer, including the already-correct schema. Bound lock acquisition at the operation/session level and define the abort or retry path. Inspect dependencies and old readers before removing a name. |
| Large UPDATE or backfill | Long transactions retain row locks, generate WAL and can exhaust disk or delay replica replay. | Commit bounded batches on a stable indexed key. Persist progress with the batch, or make replay idempotent. Test interruption and concurrent app writes. Reconcile remaining rows, including rows changed behind the cursor. Pace batches against DB and replica headroom. |

## Concurrent index builds

1. Compare existing index definitions with the proposed keys, order, uniqueness, expressions, predicate and included columns. For unique indexes, check existing duplicates and how concurrent writes maintain the invariant during the build.
2. Inspect the transaction actually opened by the migration runner, ORM or dbt adapter. Run concurrent builds outside a transaction block. If the runner cannot do this, specify the separate online preparation step and the catalog check that gates the dependent rollout. On PostgreSQL 16 partitioned tables, build eligible indexes on the leaves concurrently, then plan the parent index/attachment step separately and budget for its locks.
3. During an authorized build, follow progress via `pg_stat_progress_create_index`, inspect waits and blocking transactions, and watch WAL/disk and replica lag. Define the stop condition from the service's budget. Cancellation or failure may leave an invalid index. Inspect its definition, state, dependencies and any uniqueness enforcement before planning cleanup and retry.
4. Resolve the schema-qualified index on the intended table via `pg_index`. Compare `pg_get_indexdef(indexrelid)`, `indisvalid` and `indisready` against the expected definition and state. Confirm partition coverage where applicable. IF NOT EXISTS only checks the name. Record separate evidence for every independent database.

Use the deployed major version's manuals. [Index creation](https://www.postgresql.org/docs/16/sql-createindex.html) · [ALTER TABLE](https://www.postgresql.org/docs/16/sql-altertable.html) · [Lock conflicts](https://www.postgresql.org/docs/16/explicit-locking.html) · [Progress reporting](https://www.postgresql.org/docs/16/progress-reporting.html)
