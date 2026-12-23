# Dev Hub

For session-wide checks, consumer verification, SQL rehearsals, risk settings and review evidence, read the [change checks guide](docs/change-checks.md).

Give a coding agent one task across several repositories. Dev Hub detects the stack in each project, generates relevant skills, runs local checks after edits, and keeps shared requirements in OpenSpec.

**Codex · Claude Code · Gemini CLI · Qwen Code · Google Antigravity · Kimi Code CLI**

[Quick start](#quick-start) · [Operating systems](#operating-systems) · [Client setup](#client-setup) · [Wizard](#optional-setup-wizard) · [Checks](#checks-by-stack) · [Skills](#skills-and-project-rules) · [Settings](#settings) · [Troubleshooting](#troubleshooting)

Suppose a date filter works in a Next.js table but the FastAPI endpoint drops the end date. Put both projects in the hub and ask the agent to trace the request, fix the contract, and add a regression test. Each project keeps its own Git history and dependencies.

| When | What happens |
|---|---|
| A session starts | The hub scans manifests, updates the [project map](.hub/projects.md), and generates stack-specific skills. |
| The agent saves a file through a supported tool | The edit hook selects the nearest matching module and runs the available linters, type checks, related tests, and security checks. |
| The agent finishes the task | The final hook can request one more pass from the same agent to review the edits for regressions and security requirements. |

## Quick start

You need **Node.js 22.12 or newer** on the agent's `PATH`. The hub itself uses Node built-ins. Check the [platform requirements](#operating-systems) before running project tools.

1. On GitHub, choose **Use this template** to create a repository or **Code → Download ZIP** for a local copy. Keep the hidden directories when extracting the archive.
2. Place trusted projects beside `hub.mjs`. If the hub is under version control, consider [keeping the repositories next to the hub](#other-workspace-layouts). Check generated maps and skills for private project names before sharing them.
3. Open the **hub root** in your coding client. Inspect the hook commands and approve them if the client asks. [Kimi requires a one-time plugin installation](#kimi-code-cli-2x).
4. Start a new session. The first scan runs automatically once the client enables the hooks. No setup wizard is required.

```text
work-hub/                     Open this directory
├── hub.mjs
├── AGENTS.md
├── .hub/                     Settings, project map, runner and Kimi plugin
├── .agents/                  Shared skills and Antigravity hooks
├── .codex/
├── .claude/
├── .gemini/
├── .qwen/
├── openspec/                 Shared requirements and change history
├── api/
│   ├── manage.py
│   └── pyproject.toml
└── web/
    ├── package.json          Includes next and react
    └── tsconfig.json
```

Try this as your first prompt.

> Show me the projects in `.hub/projects.md`. For each one, name the detected stack, open the relevant skill, and tell me which checks are available. Do not edit any files.

Expect `hub-django` for `api` and `hub-nextjs` for `web` in this example. The map lists possible commands. Actual results appear after an edit. Start another session after adding or removing projects.

The CLI prompts, some diagnostics, and several bundled skills are in Russian. You can ask the agent to explain the results in English.

## Operating systems

The scanner, wizard, skill generator, and review hooks run on the host. Project checks need an isolated environment because tests, plugins, and configuration files can execute code.

| Host | How checks run |
|---|---|
| macOS | The default runner uses `/usr/bin/sandbox-exec` when installed. |
| Linux and WSL 2 | Install Bubblewrap at `/usr/bin/bwrap` and allow user namespaces. In WSL, run the agent, Node.js, and project tools inside the same Linux distribution. |
| Native Windows | Run the hub with Windows Node.js. Use Docker Desktop in Linux container mode for checks. |
| Other Node.js hosts | Use a local Docker engine capable of running Linux containers. Client availability varies by OS. |

### Docker setup

Dev Hub uses Docker when the native sandbox executable is absent. To select Docker explicitly, set `DEV_HUB_RUNNER=docker` in the environment that launches your client. This is useful on Linux hosts where Bubblewrap is installed but user namespaces are disabled.

The runner expects a **local** image named `dev-hub-checks:local`. For a small project that uses Node's built-in test runner, prepare it once in a terminal.

```sh
docker pull node:22-bookworm-slim
docker tag node:22-bookworm-slim dev-hub-checks:local
```

For other stacks, build or tag a trusted Linux image containing Node.js and your tools under that name. For example, a Python project might need Python, Ruff, mypy, pytest, and its application dependencies. Include Semgrep and Gitleaks in the image if you want those checks. Use Linux-compatible dependencies. Windows `.exe` files, `.cmd` shims, and native modules built for another OS cannot run in a Linux container.

The hook uses [Docker run](https://docs.docker.com/reference/cli/docker/container/run/) with `--pull=never`, `--network=none`, a read-only filesystem, a temporary `/tmp`, and a [read-only bind mount](https://docs.docker.com/engine/storage/bind-mounts/) for the relevant project. Semgrep receives only temporary snapshots and rules. Gitleaks reads from stdin. Allow Docker to read the project and temporary directories. Remote Docker endpoints are unsupported.

When the local engine or image is unavailable, checks report `SKIP`. The hub never falls back to running project code directly on the host. Keep using trusted repositories and images. Isolation limits writes and network access, but code can still read files exposed to it.

## Client setup

| Client | Configuration | Edit event and tools |
|---|---|---|
| [Codex](https://developers.openai.com/codex/hooks/) | `AGENTS.md` and `.codex/hooks.json` | `PostToolUse` for `apply_patch`, `Edit`, `Write` |
| [Claude Code](https://code.claude.com/docs/en/hooks) | `CLAUDE.md` and `.claude/settings.json` | `PostToolUse` for `Edit`, `MultiEdit`, `Write`, `NotebookEdit` |
| [Gemini CLI](https://geminicli.com/docs/hooks/reference/) | `GEMINI.md` and `.gemini/settings.json` | `AfterTool` for `write_file`, `replace` |
| [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/features/hooks/) | `QWEN.md` and `.qwen/settings.json` | `PostToolUse` for `write_file`, `edit`, `notebook_edit` |
| [Google Antigravity](https://antigravity.google/docs/hooks/) | `AGENTS.md` and `.agents/hooks.json` | `PostToolUse` for `write_file`, `edit_file` and legacy write tools |
| [Kimi Code CLI 2.x](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/plugins.html) | `AGENTS.md` and the installed plugin from `.hub/kimi/` | `PostToolUse` for `Write` and `Edit` |

Codex, [Gemini](https://geminicli.com/docs/cli/skills/), [Qwen](https://qwenlm.github.io/qwen-code-docs/en/users/features/skills/), [Antigravity](https://antigravity.google/docs/skills/), and Kimi share `.agents/skills/`. Claude Code uses `.claude/skills/`. If a client caches its skill list before the first scan, the agent can read the generated `SKILL.md` directly.

### Google Antigravity

Open the hub root in Antigravity App, IDE, or CLI. Review `.agents/hooks.json` and trust the workspace. Restricted Mode blocks project hooks. In the CLI, use `/hooks`. In the IDE, open **Customizations → Hooks**. Look for `dev-hub` with `SessionStart`, `PostToolUse`, and `Stop`.

The edit hook appends the check summary to the tool result using `overwriteResult`. Google documents support from App 2.38.0 and CLI 1.5.21. Gemini CLI uses its own settings and can share the same workspace.

### Kimi Code CLI 2.x

[Kimi hooks](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/hooks.html) load from user settings or an installed plugin. Dev Hub prepares a local plugin and leaves your user configuration untouched.

1. If you copied, cloned, or moved the hub, run `node hub.mjs sync` from its root to bind the plugin to the current path. The wizard and `init` do this when creating a hub.
2. Inspect `.hub/kimi/kimi.plugin.json` and `.hub/kimi/run.mjs`. In Kimi chat, run `/plugins install ./.hub/kimi` once. Confirm that `dev-hub-…` is enabled in `/plugins` and start a new session.
3. Open the hub root for each session. Kimi installs a per-user copy. The launcher checks the actual directory and ignores unrelated projects. Reinstall after moving the hub or updating the plugin itself. Disable the old binding after a move. Adding a project inside the hub requires no reinstall.

Use local sessions. In a remote Kimi session the hooks still run on the local machine and cannot verify edits on the remote host.

## Optional setup wizard

Use the wizard to select clients, project directories, scan depth, automatic updates, checks, and review passes. OpenSpec, `AGENTS.md`, and the core skills stay in every workspace.

> Run hub-wizard in English. Help me set up a separate hub for api and web. Ask one question at a time and show the proposed changes before saving.

Or run the interactive wizard from the template directory.

```sh
node hub.mjs wizard ../work-hub
```

- Use `.` for projects inside the hub or a comma-separated list such as `../api,../web`. Paths are relative to the new hub.
- Choose any combination of `codex,claude,gemini,qwen,antigravity,kimi` when creating a workspace. Existing hubs retain their client selection.
- Press Enter for a default. Use `-` to disable all items in the current checks or reviews list. Enter `yes` at the final prompt to save. Press Enter there or type `q` to exit without writing.

For an English-friendly alternative, preview a configuration using JSON. The command works in PowerShell and POSIX shells.

```sh
echo '{"agents":["codex","gemini","antigravity"],"checks":["lint","types","tests","semgrep"],"reviews":["gstack"]}' | node hub.mjs wizard ../work-hub --json
```

Add `--apply` to write the same configuration. The [wizard skill](.agents/skills/hub-wizard/SKILL.md) uses this interface. Interactive previews also support `--dry-run`.

## Example prompts

| Goal | Ask the agent |
|---|---|
| Trace a request | Follow the profile form from web to api. Identify the handler, contract, and tests. Explain only. |
| Review a change | Use hub-find-bugs on staged, unstaged, and new files in api and web. Show confirmed regressions and reproduction steps. Leave the files unchanged. |
| Fix a bug | Resetting the filter leaves the list on the old page. Reproduce the issue, fix it, and cover an empty result set. |
| Check permissions | Use hub-security-review on the editor role change. Show where the server enforces access and which tests cover both acceptance and denial. |
| Plan a feature | Propose an OpenSpec change for selecting a language in web and storing it in api. Show the contract and scenarios. Stop before implementation. |
| Verify the result | Compare the changes with the requirements. For each module, show which checks passed, failed, or did not run. |

## Checks by stack

The [scanner](.hub/profiles.mjs) reads manifests on startup. The [check planner](.hub/checks.mjs) and [runner](.hub/runner.mjs) run checks after supported edits. One task may touch several modules.

| Stack and common markers | Checks |
|---|---|
| Python, Django, FastAPI · `pyproject.toml`, `requirements*.txt`, `manage.py` | Ruff, Ruff security rules on production files, mypy or Pyright, pytest for changed or matching test files. Django also checks `tests.py` and can use `manage.py test` when pytest is absent. |
| Node.js, TypeScript, React, Next.js · `package.json`, `tsconfig*.json`, `next.config.*` | ESLint or Biome, `tsc --noEmit` for typed or configured projects, Vitest or Jest for related and directly changed tests. Matching JavaScript tests can fall back to `node --test`. |
| Go · `go.mod` | `gofmt -l` on changed files, `go vet` and `go test` on affected packages. |
| Rust · `Cargo.toml` | `cargo fmt` in check mode, `cargo check` and `cargo test` for the module. |
| Terraform, Dockerfile, Helm | `terraform fmt -check`, Hadolint, or `helm lint` for YAML edits in a chart. |
| Compose and dbt | Stack guidance only. No automatic Compose or dbt commands. |
| Python, JavaScript, TypeScript, Go | [Semgrep](https://semgrep.dev/docs/cli-reference) runs the [local rules](.hub/semgrep.yml) on snapshots of edited files. |
| Text files in any project | [Gitleaks](https://github.com/gitleaks/gitleaks) scans the complete edited file. Git history is outside this check. |

Native checks look for executables in `.venv/bin`, `node_modules/.bin`, and `PATH`. For Semgrep the native runner first checks `~/.local/share/dev-hub/semgrep-1.190.0/bin/semgrep`. See the [Semgrep installation guide](https://semgrep.dev/docs/getting-started/quickstart). The Docker runner uses Linux tools in the image or mounted project. Dev Hub does not install dependencies or execute arbitrary script strings from `package.json`.

### Reading the result

Here is an example summary for `api/users.py`, translated into English.

```text
api · OK · ruff
api · FAIL · mypy · exit 1 · line 24
api · SKIP · pytest · no matching tests
```

- **OK** means the command completed successfully. A passing linter covers only its configured rules.
- **FAIL** means a tool reported a problem, exceeded its time limit, or flagged a possible secret. Edits stay in place. Review the issue, fix it within scope, and rerun the check. Keep secret values out of chat.
- **SKIP** means the check did not run or did not cover the intended files. In this example, the behavior of `users.py` still needs a test.

The agent gets a summary without raw test logs. Shell writes such as `cp` can bypass the edit hook. If `autoCheck` is enabled and manual checks are allowed, [AGENTS.md](AGENTS.md) instructs the agent to run `verify` on those files. Saving in a separate editor also produces no agent event. Ask the agent to check the paths or run the following command.

```sh
node hub.mjs verify api/users.py web/app/page.tsx
```

Related tests cover only part of the application. Plan full CI, integration tests, UI checks, and migration verification separately.

## Skills and project rules

The template includes 18 core skills. The hub adds `hub-<stack>` profiles when it finds matching projects. The portable backend guide lives separately under `rules/`.

| Where to look | What it covers |
|---|---|
| [AGENTS.md](AGENTS.md) | Task scope, Git permissions, data handling, and reporting. |
| [Project map](.hub/projects.md) and [skills](.agents/skills/) | Project locations and the profiles to use for each module. |
| [hub-find-bugs](.agents/skills/hub-find-bugs/SKILL.md) | Functional regressions in staged, unstaged, and new files. The agent should distinguish new defects from existing issues and show a reproducible failure. |
| [hub-review](.agents/skills/hub-review/SKILL.md) and [hub-adr](.agents/skills/hub-adr/SKILL.md) | Acceptance criteria and architectural decisions. |
| [Backend safety](rules/backend-change-safety/SKILL.md) and [frontend safety](.agents/skills/frontend-change-safety/SKILL.md) | API contracts, query load, locks, migrations, UI state, accessibility, and performance. A personal `~/.codex/skills/backend-change-safety/SKILL.md` takes precedence when available. |
| [security-best-practices](.agents/skills/security-best-practices/SKILL.md) and [security-threat-model](.agents/skills/security-threat-model/SKILL.md) | Stack-specific guidance and trust boundaries adapted from [OpenAI Skills](https://github.com/openai/skills). |
| [hub-security-review](.agents/skills/hub-security-review/SKILL.md) | Requirements informed by [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) and [ECC](https://github.com/affaan-m/ECC/tree/main/skills/security-review). For access changes, check permitted and denied actions and verify that denial causes no unintended write. |
| [Review template](rules/review.md) and [multi-project plan](rules/build-plan-template.md) | Cross-project contracts, rollout order, and review evidence. |

### OpenSpec workflow

The hub uses [OpenSpec 2.4.1](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.4.1). Start with the [OpenSpec skill](.agents/skills/openspec/SKILL.md), [SpecOps guide](SPECOPS.md), and [workflow](WORKFLOW.md). The seven operations are available by skill name. Claude Code also includes `/opsx:*` commands.

| Task | Workflow |
|---|---|
| Explore a question | Use `openspec-explore`. A question alone requires no new files. |
| Restore agreed behavior | Follow the [short bug-fix workflow](rules/specops.md). Describe the defect and verify a regression test. |
| Change behavior | `openspec-propose` prepares requirements, design, and tasks in `openspec/changes/<id>/`. Use `openspec-update-change` for revisions and `openspec-apply-change` after approval. |
| Verify and archive | `openspec-verify-change` compares the implementation with the requirements. Use `openspec-sync-specs` for early synchronization and `openspec-archive-change` after approval to archive. Accepted specifications live in `openspec/specs/`. |

Strict validation and archiving need the [OpenSpec CLI](SPECOPS.md#cli). Discovery and code checks work independently. Commits, pushes, deployments, and live data changes require separate authorization.

## Automatic review

After a batch of edits, the final hook asks the same agent to perform the enabled reviews. Gemini CLI uses `AfterAgent`. The other clients use `Stop`. A `block`, `deny`, or `continue` response can request another turn. It does not undo edits.

| Pass | Scope |
|---|---|
| [Cloudflare Security Audit guidance](.agents/skills/cloudflare-security-audit/SKILL.md) | Checks the protective properties of this change against existing rules, code, and tests. The local adaptation does not perform a full system audit. |
| [gstack /review](.agents/skills/gstack-review/SKILL.md) | Checks contracts, ordering, regressions, and affected callers using the [bundled checklist](.agents/skills/gstack-review/checklist.md). It makes no automatic fixes or PR comments. |

A continuation can consume additional tokens. The hub creates an empty, single-use marker in the temporary directory. It stores no conversation text, source code, or file paths. Markers expire after six hours. If the client supplies no session ID, the edit hook returns review instructions immediately.

Ask for the evidence behind each finding and the reason for any skipped review. A hook request alone cannot establish that the agent completed a review. You can also ask the agent to apply both skills in read-only mode. The client's own `/review` command stays unchanged.

Semgrep uses six local rules for TLS verification, swallowed errors, focused tests, and ignored Go errors. The hub disables remote rule downloads, metrics, and version checks for this scan. It does not configure a second model or remote review service. Your coding client controls data sent to the primary model provider.

## Settings

Edit [`.hub/config.json`](.hub/config.json) in the hub root. The template ships with these defaults.

```json
{
  "projects": ["."],
  "depth": 3,
  "claude": true,
  "gemini": true,
  "qwen": true,
  "antigravity": true,
  "kimi": true,
  "autoSync": true,
  "autoCheck": true,
  "checks": {
    "lint": true,
    "types": true,
    "tests": true,
    "gitleaks": true,
    "semgrep": true
  },
  "reviews": {
    "cloudflare": true,
    "gstack": true
  }
}
```

- `projects` lists roots relative to the hub. `.` means the hub itself. `depth` ranges from 0 through 6. At 0 the scanner inspects only each root.
- `autoSync` refreshes the map and skills at startup. `autoCheck` controls edit checks and final reviews.
- `checks` toggles individual groups. Disabling `types` skips separate type-check commands. Tools such as `go test` still compile code.
- `reviews` controls each review pass. Set both values to `false` to avoid an extra review turn.
- Choose clients when creating a hub. Use client settings to pause a hook. Keep custom instructions in a separate skill. Synchronization manages the map, `.hub/generated.json`, and generated stack profiles.

Each edit hook covers up to 64 text files of at most 1 MiB each. Deleted files, links, and binary data are skipped. The runner budgets up to 30 seconds per command and 90 seconds per batch. The edit hook timeout is 120 seconds.

## Other workspace layouts

Run these commands from the template directory. An existing hub does not need another `init`.

**Sibling repositories.** Keep `api` and `web` where they are. Paths passed to `--project` are relative to the new hub. Allow your agent to read the sibling directories.

```sh
node hub.mjs init ../work-hub --project ../api --project ../web
```

**Existing application.** Preview the files first, then apply the setup.

```sh
node hub.mjs init ../my-app --dry-run
node hub.mjs init ../my-app
```

All six clients are selected by default. Available exclusions are `--no-claude`, `--no-gemini`, `--no-qwen`, `--no-antigravity`, and `--no-kimi`. Use the wizard to omit Codex. Pass `--no-auto-sync` to refresh profiles manually.

If `README.md` already exists, the installer writes `DEV-HUB.md` when that name is free. It preserves existing client instructions, custom hook groups, and `openspec/config.yaml`. An existing `AGENTS.md` gets a link to the hub rules.

## Troubleshooting

| Symptom | What to check |
|---|---|
| Empty map | Open the directory containing `hub.mjs`. Check Node.js on the client's `PATH`, workspace trust, `SessionStart`, and `autoSync`. Start a fresh session. |
| Missing project | Check the configured roots, scan depth, and manifests. Hidden folders, symlinks, dependency directories, and build outputs are skipped. Large or malformed manifests can trigger warnings. |
| Skills appear but checks do not run | Check `autoCheck` and the [edit tool](#client-setup). Ask whether the agent used a shell command. |
| Antigravity hooks are inactive | Check the `dev-hub` group and workspace trust. For Kimi, check the [installed plugin and directory binding](#kimi-code-cli-2x). |
| No review | Check `reviews` and the final hook. Read-only sessions and repeated completion events do not schedule another pass. |
| Isolation or tool skipped | Check the [host requirements](#operating-systems), installed tools, and project dependencies. For Docker, verify the local image tag and Linux container mode. |
| Tests skipped | Compare the test layout with the project's CI commands. Ask the agent to identify the right test explicitly. |
| Sync conflict | Keep a copy of your edits. Compare them with the template and move custom instructions into a separate skill before syncing. |

### Command reference

| Command | Result |
|---|---|
| `node hub.mjs scan .` | Scan the specified directory at the default depth without writing. |
| `node hub.mjs check` | Check maps, skills, hooks, and archived specs. Exit codes are 0 for consistency, 1 for drift or spec issues, and 2 for invalid configuration or conflicts. |
| `node hub.mjs sync --dry-run` | Preview changes to generated files. |
| `node hub.mjs sync` | Refresh generated files. Obsolete profiles are removed only if unchanged. |
| `node hub.mjs verify api/users.py web/app/page.tsx` | Check specific files. Failures and skips produce a nonzero exit status. |
| `node hub.mjs wizard [directory]` | Customize setup interactively or pass JSON on stdin with `--json`. |
| `node hub.mjs --help` | Show command syntax. |

<!-- dev-hub-template-only -->
## Template development

Run the [test suite](tests/) from the template root. The OpenSpec integration test needs an executable path in `TEST_OPENSPEC`. Optional integrations may be skipped when their prerequisites are unavailable.

```sh
node --test tests/*.test.mjs
node hub.mjs check
```

For example, with OpenSpec 2.4.1 on your PATH in a POSIX shell, run `TEST_OPENSPEC="$(command -v openspec)" node --test tests/*.test.mjs`. In PowerShell, set `$env:TEST_OPENSPEC = (Get-Command openspec).Source` before running the suite.

[Platform tests](tests/platform.test.mjs) exercise the generated hook commands with synthetic events. The [manual GitHub Actions workflow](.github/workflows/platforms.yml) runs on Windows and Linux. [Client tests](tests/clients.test.mjs) cover skill generation, check results, review continuation, and Kimi's directory binding. These tests require no agent accounts and do not measure how a live model uses a skill.

[Research notes](RESEARCH.md) compare security and review projects. The [template audit](AUDIT.md) describes which parts of the original workspace were reused. Bundled components include license notices for [OpenSpec](.hub/OpenSpec-LICENSE), [security-best-practices](.agents/skills/security-best-practices/LICENSE.txt), [security-threat-model](.agents/skills/security-threat-model/LICENSE.txt), [Cloudflare](.agents/skills/cloudflare-security-audit/LICENSE), and [gstack](.agents/skills/gstack-review/LICENSE).
