import { shell } from './shell.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
  realpathSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { semgrepBin, semgrepTask } from '../.hub/semgrep.mjs'
import { runChecks } from '../.hub/runner.mjs'
const home = resolve(import.meta.dirname, '..')
function setup(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'hub wizard ')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'work hub')
  const path = (p) => join(root, p)
  const read = (p) => readFileSync(path(p), 'utf8')
  const run = (args, input = '', status = 0) => {
    const cmd = spawnSync(process.execPath, [join(home, 'hub.mjs'), ...args], {
      cwd: temp,
      encoding: 'utf8',
      input,
    })
    assert.equal(cmd.status, status, cmd.stderr + cmd.stdout)
    return cmd.stdout
  }
  const wizard = (answers, apply = true) =>
    JSON.parse(
      run(['wizard', root, '--json', ...(apply ? ['--apply'] : [])], JSON.stringify(answers)),
    )
  function hook(id, event, fields = {}) {
    const config = JSON.parse(
      read(id === 'codex' ? '.codex/hooks.json' : '.' + id + '/settings.json'),
    )
    assert.equal(config.hooks[event].length, 1)
    const group = config.hooks[event][0]
    if (event === 'Stop' || event === 'AfterAgent') assert.equal(group.matcher, undefined)
    const cmd = shell(group.hooks[0].command, {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        TMPDIR: temp,
        CLAUDE_PROJECT_DIR: root,
        GEMINI_PROJECT_DIR: root,
        QWEN_PROJECT_DIR: root,
      },
      input: JSON.stringify({ cwd: root, session_id: id, hook_event_name: event, ...fields }),
    })
    assert.equal(cmd.status, 0, cmd.stderr)
    return cmd.stdout ? JSON.parse(cmd.stdout) : {}
  }
  return { root, path, read, run, wizard, hook }
}
test('wizard preview and cancellation are read-only, project settings and OpenSpec survive', (t) => {
  const { root, path, read, run, wizard } = setup(t)
  const selected = {
    agents: ['qwen', 'gemini'],
    depth: 2,
    checks: ['semgrep'],
    reviews: ['gstack'],
  }
  assert.equal(wizard(selected, false).applied, false)
  assert.ok(!existsSync(root))
  assert.match(run(['wizard', root], 'q\n'), /Отменено/)
  assert.ok(!existsSync(root))
  assert.match(run(['wizard', root], '\n\n\n\n\n\n\nнет\n'), /Без записи/)
  assert.ok(!existsSync(root))
  wizard(selected)
  assert.ok(existsSync(path('.qwen/settings.json')))
  assert.ok(existsSync(path('.gemini/settings.json')))
  assert.ok(!existsSync(path('.claude')))
  assert.ok(!existsSync(path('.codex')))
  for (const name of [
    'AGENTS.md',
    'openspec/config.yaml',
    '.agents/skills/openspec/SKILL.md',
    '.agents/skills/hub-wizard/SKILL.md',
  ])
    assert.ok(existsSync(path(name)), name)
  const initial = read('.hub/config.json')
  const core = read('openspec/config.yaml')
  assert.equal(wizard({ autoCheck: false }, false).config.autoCheck, false)
  assert.equal(read('.hub/config.json'), initial)
  const changed = wizard({ autoSync: false, checks: ['tests'], reviews: [] })
  assert.equal(changed.config.autoSync, false)
  assert.equal(changed.config.depth, 2)
  assert.equal(changed.config.checks.semgrep, false)
  assert.equal(changed.config.checks.tests, true)
  assert.equal(changed.config.reviews.cloudflare, false)
  assert.equal(read('openspec/config.yaml'), core)
  assert.equal(wizard({}, false).changes.length, 0)
})
test('wizard rejects impossible selections and never allows removal of required OpenSpec', (t) => {
  const { root, run } = setup(t)
  for (const data of [
    { openspec: false },
    { agents: [] },
    { depth: 7 },
    { reviews: ['unknown'] },
    { checks: ['shell'] },
    { autoCheck: 'true' },
  ]) {
    run(['wizard', root, '--json', '--apply'], JSON.stringify(data), 2)
    assert.ok(!existsSync(root))
  }
})
test('step-by-step wizard installs a single client with a sibling project', (t) => {
  const { root, path, read, run } = setup(t)
  const project = join(root, '..', 'api service')
  mkdirSync(project)
  writeFileSync(join(project, 'go.mod'), 'module sample')
  const output = run(
    ['wizard', root],
    'nope\nclaude\n../api service\n9\n1\nда\n-\n{}\nда\nlint,types\ncloudflare\nда\n',
  )
  assert.match(output, /Сохранено/)
  assert.match(read('.hub/projects.md'), /hub-go/)
  const c = JSON.parse(read('.hub/config.json'))
  assert.equal(c.claude, true)
  assert.equal(c.codex, false)
  assert.equal(c.reviews.cloudflare, true)
  assert.equal(c.reviews.gstack, false)
  assert.ok(existsSync(path('.claude/skills/gstack-review/checklist.md')))
  assert.ok(!existsSync(path('.qwen')))
})
for (const id of ['codex', 'claude', 'gemini', 'qwen']) {
  test(
    id + ' schedules one same-session review per edit batch, never loops or leaks content',
    (t) => {
      const { wizard, hook, path, read } = setup(t)
      wizard({ checks: [] })
      const gemini = id === 'gemini'
      const finished = gemini ? 'AfterAgent' : 'Stop'
      const after = gemini ? 'AfterTool' : 'PostToolUse'
      const changes =
        id === 'codex'
          ? {
              tool_name: 'apply_patch',
              tool_input: { command: '*** Update File: file.ts\n+PRIVATE_CANARY' },
            }
          : {
              tool_name: id === 'claude' ? 'Write' : 'write_file',
              tool_input: { file_path: 'file.ts', content: 'PRIVATE_CANARY' },
            }
      writeFileSync(path('file.ts'), 'PRIVATE_CANARY')
      assert.deepEqual(hook(id, finished), {})
      hook(id, after, { ...changes, tool_response: { error: 'write failed' } })
      assert.deepEqual(hook(id, finished), {})
      for (let i = 0; i < 2; i++)
        assert.match(hook(id, after, changes).hookSpecificOutput.additionalContext, /gstack-review/)
      assert.deepEqual(hook(id, finished, { session_id: 'someone-else' }), {})
      const out = hook(id, finished)
      assert.equal(out.decision, gemini ? 'deny' : 'block')
      assert.match(out.reason, /cloudflare-security-audit/)
      assert.match(out.reason, /gstack-review/)
      assert.doesNotMatch(JSON.stringify(out), /PRIVATE_CANARY|file\.ts/)
      assert.deepEqual(hook(id, finished), {})
      hook(id, after, changes)
      assert.deepEqual(hook(id, finished, { stop_hook_active: true }), {})
      assert.deepEqual(hook(id, finished), {})
      wizard({ reviews: ['cloudflare'] })
      hook(id, after, changes)
      const single = hook(id, finished)
      assert.match(single.reason, /cloudflare-security-audit/)
      assert.doesNotMatch(single.reason, /gstack-review/)
      wizard({ autoCheck: false })
      hook(id, after, changes)
      assert.deepEqual(hook(id, finished), {})
      assert.match(read('.agents/skills/cloudflare-security-audit/LICENSE'), /Cloudflare/)
      assert.match(read('.agents/skills/gstack-review/LICENSE'), /Garry Tan/)
    },
  )
}
test('only selected groups run and skipped analyzers are not reported as success', (t) => {
  const { wizard, path, hook } = setup(t)
  wizard({ reviews: [], checks: [] })
  writeFileSync(path('app.py'), 'print(42)')
  const out = hook('claude', 'PostToolUse', {
    tool_name: 'Write',
    tool_input: { file_path: 'app.py' },
  })
  assert.doesNotMatch(
    out.hookSpecificOutput.additionalContext,
    /semgrep|gitleaks|ruff|gstack-review/,
  )
  const task = semgrepTask(home, [{ file: 'a.ts', index: 1, input: 'a' }])
  assert.equal(task.result(0, '{}')[0], 'FAIL')
  assert.equal(task.result(0, '{"results":[],"errors":[],"paths":{"scanned":[]}}')[0], 'SKIP')
})
test(
  'Semgrep scans edited snapshots offline, detects focused tests and hides source',
  {
    skip:
      !semgrepBin() ||
      !existsSync(process.platform === 'darwin' ? '/usr/bin/sandbox-exec' : '/usr/bin/bwrap'),
  },
  async () => {
    const input = [
      { file: 'src/a.ts', index: 1, input: 'test("PRIVATE_CANARY",()=>{})' },
      { file: 'main.go', index: 2, input: 'package main\nfunc main(){}' },
      { file: 'main.py', index: 3, input: 'n = 1' },
    ]
    const ok = await runChecks([semgrepTask(home, input)])
    assert.equal(ok[0].status, 'OK', JSON.stringify(ok))
    input[0].input = 'test.only("PRIVATE_CANARY",()=>{})'
    const failed = await runChecks([semgrepTask(home, input)])
    assert.equal(failed[0].status, 'FAIL')
    assert.match(failed[0].reason, /hub-js-only/)
    assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_CANARY/)
  },
)
