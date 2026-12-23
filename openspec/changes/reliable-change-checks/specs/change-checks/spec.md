## ADDED Requirements

### Requirement: Complete change verification
The hub SHALL detect and check versions changed during a session and SHALL distinguish FAIL and SKIP from successful coverage.

#### Scenario: A shell modifies a tracked source file
- **WHEN** a session starts, a shell changes source, and the agent finishes
- **THEN** the finish hook checks the changed version and requests final review once

### Requirement: Project-specific checks
The hub SHALL inspect migration history, use a supported local TypeScript project and include consumers of changed local packages.

#### Scenario: A shared type changes
- **WHEN** a detected package has a local consumer and its contract changes
- **THEN** the hub includes the consumer in type and test planning and reports missing tools

#### Scenario: A SQL migration changes
- **WHEN** a migration or its journal changes
- **THEN** the hub reports structural problems and marks database coverage pending until a disposable rehearsal runs

### Requirement: Safe database rehearsal
The hub SHALL offer explicit PostgreSQL rehearsal using a local container with bounded resources, no host database access and cleanup.

#### Scenario: Existing data and a competing lock
- **WHEN** a valid local rehearsal plan is supplied
- **THEN** the hub exercises fresh installation, upgrade with data, legacy access and a competing lock and reports each outcome

### Requirement: Evidence-based readiness
The hub SHALL report risk, checks and normalized review outcomes for the current version without claiming review completion from hook dispatch.

#### Scenario: New edits invalidate review
- **WHEN** a file changes after review evidence was recorded
- **THEN** the hub requires fresh checks and review evidence for that version
