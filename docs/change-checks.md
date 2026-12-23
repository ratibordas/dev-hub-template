# Change checks

The hub supports the same scanner and check planner for Codex, Claude Code, Gemini CLI, Qwen Code, Antigravity and Kimi Code. Start at the hub root with trusted hooks enabled. Each client still needs its documented installation and supported version. Review-request delivery depends on the native client adapter.

## Project configuration

The optional wizard accepts `criticalPaths` as relative path prefixes and `typeProjects` as a mapping from module paths to compiler configuration files. Both interactive and JSON modes expose these settings. For example, use `criticalPaths: ["api/auth", "web/data/migrations"]` and `typeProjects: {"web": "tsconfig.typecheck.json"}` in JSON wizard answers. Existing project instructions remain authoritative.

The planner recognizes a simple local `tsc -p` command in `typecheck` or `type-check`. It runs the compiler directly through the isolated runner. An ambiguous script produces SKIP for configuration coverage. Changes to test files with a custom compiler project require separate test type coverage.

The project map shows detected local package edges from file dependencies, workspace dependencies, TypeScript references and paths. Consumer checks traverse reverse edges with a 64-module limit. A missing consumer test runner is SKIP. Unrelated modules are excluded.

## Session completion

With autoCheck enabled and a session ID supplied, SessionStart records the hashes of pre-existing Git changes. The finish hook reads Git status for detected repositories and checks changed versions, including shell writes. It uses read-only Git commands. Temporary state is private to the workspace and client session and expires after six hours. Unsupported or oversized inputs are reported as missing evidence. Outside Git, use edit events and explicit `verify` paths.

Use `node hub.mjs report <session-id>` to read readiness. Adapters that namespace sessions use the client prefix, for example `gemini:<session-id>`. Results cover checks the hub actually ran. High-risk changes list additional negative-test and recovery evidence and remain pending acceptance.

After reading the selected review skills, the agent may submit normalized outcomes through `node hub.mjs review-result <session-id>`. Send JSON on stdin with `version` from the current report and a `reviews` array. Each review has `source` (`semgrep`, `gitleaks`, `cloudflare`, `gstack`), `status` (`OK`, `FAIL`, `SKIP`, `requested`) and optional `findings`. A finding has `location`, stable `cause` and `state` (`confirmed` or `hypothesis`). Location and cause are hashed for storage. Descriptions, source excerpts and raw logs are discarded. Matching identity combines provenance. An absent review stays SKIP. A new file version invalidates previous evidence.

## Migration checks

Edits under migration or Drizzle directories trigger backend safety guidance even in Next.js. Drizzle journal validation checks order, unique tags, timestamps and matching SQL files. SQL inspection flags potentially blocking or destructive statements for review. It does not prove production safety. Migration identities must also be compared with the applied history.

For a real rehearsal, prepare the local image alias `dev-hub-postgres:local` from a trusted PostgreSQL 16 image. The hub never downloads an image. Run `node hub.mjs rehearse tests/fixtures/migrations/plan.json` for the synthetic example. Missing Docker or the image produces SKIP and a nonzero exit code. Rehearsal is opt-in and never runs SQL against an existing database on save.

A plan names six SQL files in its own directory: `baseline`, `upgrade`, `seed`, `assertions`, `legacy`, `lock`. SQL must use regular local files and no psql commands. Assertions should raise an error when a required invariant fails. The lock fixture begins a transaction and acquires an exclusive table lock. The runner checks a competing migration's lock timeout. Set fixtures for the actual engine, schema, expected rows and old application's queries. The included example exercises a tiny synthetic table and is not a production load benchmark.

The container has no network or host mounts, runs as postgres with a read-only root, drops capabilities and uses bounded temporary storage. It is removed after every outcome. Checks are portable Node.js code. Docker Desktop in Linux-container mode supplies PostgreSQL on Windows and macOS. On Linux use a running local Docker service.

## Integration tests

The consumer integration accepts `TEST_TYPESCRIPT_DIR` pointing to an installed JavaScript TypeScript compiler distribution, including its library files. Version 5.9.3 was exercised. It copies the compiler into a disposable project and runs through the isolated planner. A native compiler distribution may also require its platform package and is not covered by this fixture. Without the variable, this optional integration is explicitly skipped. Set `TEST_OPENSPEC` to the OpenSpec executable to enable its integration test. The migration rehearsal is a separate explicit command.
