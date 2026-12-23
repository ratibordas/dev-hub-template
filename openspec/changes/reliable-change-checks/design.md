# Design

Reuse the existing scanner, nearest-module planner, native client adapters and isolated runner. Read bounded manifest data without executing configuration. Build local dependency edges and traverse reverse edges once with a limit. Resolve explicit compiler projects inside each module.

Store per-session baselines and checked versions in private temporary files. Discover Git changes using read-only commands, hash contents and check missed versions before final review. Unknown or missing coverage stays incomplete. Security review ingestion stores only normalized identity and provenance and binds evidence to a checked version.

SQL migration inspection runs without a database. Rehearsal is an explicit command against a short-lived, resource-limited, network-disabled PostgreSQL container from a preinstalled local image. SQL fixtures are bounded regular files. Every phase reports its own result and cleanup is mandatory.

All new settings are optional. Default clients and autoCheck behavior remain compatible. Rollback is restoring the baseline hub files and disabling an optional new setting. Existing application schemas and deployments are unaffected.
