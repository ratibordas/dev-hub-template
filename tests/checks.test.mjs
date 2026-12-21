import { shell } from './shell.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve, delimiter } from 'node:path'
import { binary, runChecks } from '../.hub/runner.mjs'
import { randomBytes } from 'node:crypto'

const cli = resolve(import.meta.dirname, '../hub.mjs')
const sandbox = process.platform === 'darwin' ? '/usr/bin/sandbox-exec' : '/usr/bin/bwrap'
const isolated = { skip: process.env.DEV_HUB_RUNNER === 'docker' || !existsSync(sandbox) }
function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'qa hub ')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'workspace')
  const path = (p) => join(root, p)
  function put(p, data = '') {
    const file = path(p)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
    return file
  }
  const read = (p) => readFileSync(path(p), 'utf8')
  function stub(p, code) {
    chmodSync(put(p, '#!/usr/bin/env node\nconst args = process.argv.slice(2)\n' + code), 0o755)
  }
  const env = {
    ...process.env,
    CLAUDE_PROJECT_DIR: root,
    UNSAFE_PARENT_VALUE: 'do not inherit',
    PATH: join(base, 'bin') + delimiter + process.env.PATH,
  }
  function run(cmd, args, options = {}) {
    const result = spawnSync(cmd, args, { env, cwd: root, encoding: 'utf8', ...options })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    return result.stdout
  }
  function init() {
    mkdirSync(root, { recursive: true })
    run(process.execPath, [cli, 'init', root, '--claude'])
  }
  function hook(event = 'PostToolUse', data = {}, claude = false) {
    const group = JSON.parse(read(claude ? '.claude/settings.json' : '.codex/hooks.json')).hooks[
      event
    ].at(-1)
    const result = shell(group.hooks[0].command, {
      cwd: root,
      env,
      input: JSON.stringify(data),
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    const out = result.stdout
    return out ? JSON.parse(out) : {}
  }
  function edit(...files) {
    const command = [
      '*** Begin Patch',
      ...files.map((p) => '*** Update File: ' + p),
      '*** End Patch',
    ].join('\n')
    return hook('PostToolUse', { tool_name: 'apply_patch', tool_input: { command } })
      .hookSpecificOutput.additionalContext
  }
  return { root, put, path, stub, read, init, run, hook, edit }
}

test('security skills, references, licenses and review rules reach both skill directories', (t) => {
  const { init, read, hook } = fixture(t)
  init()
  const start = hook('SessionStart').hookSpecificOutput.additionalContext
  for (const skill of ['security-best-practices', 'security-threat-model']) {
    assert.ok(start.includes(skill))
    for (const target of ['.agents', '.claude']) {
      const folder = target + '/skills/' + skill + '/'
      assert.match(read(folder + 'SKILL.md'), /Hub workflow/)
      assert.match(read(folder + 'LICENSE.txt'), /Apache License/)
      assert.ok(
        read(
          folder +
            'references/' +
            (skill === 'security-threat-model'
              ? 'security-controls-and-assets'
              : 'python-fastapi-web-server-security') +
            '.md',
        ).length > 500,
      )
    }
  }
})

test(
  'Codex batches a patch by module, uses fixed argv, isolates caches and omits test output',
  isolated,
  (t) => {
    const { put, init, stub, edit, path } = fixture(t)
    put(
      'web/package.json',
      JSON.stringify({
        dependencies: { next: '16' },
        scripts: { test: 'exit 72', lint: 'exit 72' },
      }),
    )
    put('web/src/tsconfig.json', '{}')
    put('web/src/a b.tsx')
    put('web/src/-flag.ts')
    put('api/pyproject.toml', '[project]\ndependencies=["fastapi"]')
    put('api/app/users.py')
    put('api/tests/app/test_users.py')
    put('other/go.mod', 'module untouched')
    const check = String.raw
    stub(
      'web/node_modules/.bin/eslint',
      check`
 const fs=require('node:fs')
 if(process.env.UNSAFE_PARENT_VALUE||JSON.stringify(args)!==JSON.stringify(['--no-fix','--','./a b.tsx','./-flag.ts'])) process.exit(2)
 fs.writeFileSync(process.env.TMPDIR+'/ok','yes')
 try{fs.writeFileSync('bad','should never be written');process.exit(3)}catch{}
 console.log('HIDDEN_TEST_OUTPUT')
 `,
    )
    stub(
      'web/node_modules/.bin/tsc',
      "if(!args.includes('--noEmit')||!args.includes('tsconfig.json'))process.exit(4)",
    )
    stub(
      'web/node_modules/.bin/vitest',
      "if(args[0]!=='related'||!args.includes('--run')||!args.includes('./a b.tsx'))process.exit(5)",
    )
    for (const tool of ['mypy', 'ruff'])
      stub('api/.venv/bin/' + tool, "if(args.at(-1)!=='./app/users.py')process.exit(7)")
    stub('api/.venv/bin/pytest', "if(args.at(-1)!=='./tests/app/test_users.py')process.exit(8)")
    init()
    const output = edit(
      'web/src/a b.tsx',
      'api/app/users.py',
      'web/src/-flag.ts',
      'web/src/a b.tsx',
    )
    for (const name of ['eslint', 'tsc', 'vitest related', 'ruff', 'ruff S', 'mypy', 'pytest'])
      assert.ok(output.includes('OK · ' + name), output)
    assert.doesNotMatch(output, /FAIL|HIDDEN_TEST_OUTPUT|go vet|eslint ×/)
    assert.ok(!existsSync(path('web/src/bad')))
  },
)

test(
  'Claude reports failed tests, distinguishes missing tests and ignores unsuccessful edits',
  isolated,
  (t) => {
    const { put, init, stub, hook } = fixture(t)
    put('web/package.json', '{}')
    const file = put('web/test.test.js')
    stub('web/node_modules/.bin/eslint', 'process.exit(0)')
    stub(
      'web/node_modules/.bin/jest',
      "console.error('HIDDEN_TEST_OUTPUT');process.exit(args.includes('--runTestsByPath')?7:6)",
    )
    init()
    const event = { tool_name: 'Write', tool_input: { file_path: file } }
    const failed = hook('PostToolUse', event, true)
    assert.match(failed.systemMessage, /FAIL · jest tests · код 7/)
    assert.doesNotMatch(JSON.stringify(failed), /HIDDEN_TEST_OUTPUT/)
    stub('web/node_modules/.bin/jest', "console.error('No tests found');process.exit(1)")
    assert.match(
      hook('PostToolUse', event, true).hookSpecificOutput.additionalContext,
      /SKIP · jest tests/,
    )
    assert.deepEqual(hook('PostToolUse', { ...event, tool_response: { is_error: true } }, true), {})
  },
)

test(
  'Go targets the changed package, no tests is a skip and gofmt differences fail',
  isolated,
  (t) => {
    const { put, init, stub, edit } = fixture(t)
    put('server/go.mod', 'module example.test')
    put('server/pkg/a.go')
    put('server/pkg/b.go')
    stub('../bin/gofmt', "console.log('pkg/a.go')")
    stub(
      '../bin/go',
      "if(args.at(-1)!=='./pkg'||args.includes('./...'))process.exit(1);if(args[0]==='test') console.log('[no test files]')",
    )
    init()
    const out = edit('server/pkg/a.go', 'server/pkg/b.go')
    assert.match(out, /FAIL · gofmt/)
    assert.match(out, /OK · go vet/)
    assert.match(out, /SKIP · go test \.\/pkg/)
  },
)

test('unknown, linked, oversize and out-of-scope inputs never start a project tool', (t) => {
  const { put, init, path, edit, read } = fixture(t)
  put('web/package.json', '{}')
  put('web/src/large.js', 'a'.repeat(1048577))
  put('../outside.js')
  if (process.platform !== 'win32') symlinkSync(path('../outside.js'), path('web/link.js'))
  symlinkSync(path('../'), path('web/alias'), 'junction')
  init()
  const result = edit(
    'web/link.js',
    'web/alias/outside.js',
    '../outside.js',
    'web/src/large.js',
    'deleted.js',
  )
  assert.match(result, /SKIP/)
  assert.doesNotMatch(result, /gitleaks|eslint/)
  put('web/app.js')
  put(
    '.hub/config.json',
    JSON.stringify({ ...JSON.parse(read('.hub/config.json')), autoCheck: false }),
  )
  assert.match(edit('web/app.js'), /отключены/)
})

test(
  'runner denies network listening on macOS, limits runtime and reports missing tools',
  isolated,
  async (t) => {
    const { root, init } = fixture(t)
    init()
    const task = { cwd: root, label: 'check', bin: process.execPath }
    const result = await runChecks(
      [
        {
          ...task,
          args: [
            '-e',
            "require('net').createServer().on('error',e=>process.exit(e.code==='EPERM'||e.code==='EACCES'?0:2)).listen(0,'127.0.0.1',()=>process.exit(1))",
          ],
        },
        { ...task, args: ['-e', 'setTimeout(()=>{},10000)'] },
        { ...task, bin: undefined },
      ],
      { limit: 700 },
    )
    if (process.platform === 'darwin') assert.equal(result[0].status, 'OK')
    assert.equal(result[1].reason, 'таймаут')
    assert.equal(result[2].status, 'SKIP')
  },
)

test(
  'Gitleaks detects synthetic token without disclosing it, verify exits nonzero',
  { skip: isolated.skip || !binary('gitleaks') },
  (t) => {
    const { root, put, init, edit, path } = fixture(t)
    const token = 'gh' + 'p_' + randomBytes(18).toString('hex')
    put('web/package.json', '{}')
    put('web/config.env', 'token=' + token)
    init()
    const message = edit('web/config.env')
    assert.match(message, /FAIL · gitleaks · возможный секрет/)
    assert.ok(!message.includes(token))
    const run = spawnSync(process.execPath, [path('hub.mjs'), 'verify', 'web/config.env'], {
      cwd: root,
      encoding: 'utf8',
    })
    assert.equal(run.status, 1)
    assert.ok(!run.stdout.includes(token))
  },
)

for (const [client, event, tool, entry, unit] of [
  ['gemini', 'AfterTool', 'replace', 'GEMINI.md', 1000],
  ['qwen', 'PostToolUse', 'edit', 'QWEN.md', 1],
]) {
  test(client + ' runs the shared checks on first edit and keeps hooks stable', isolated, (t) => {
    const { root, put, init, path, stub, run, read } = fixture(t)
    init()
    const settings = '.' + client + '/settings.json'
    const original = read(settings)
    const groups = JSON.parse(original).hooks
    const start = groups.SessionStart[0].hooks[0]
    const edit = groups[event][0].hooks[0]
    assert.equal(start.timeout, 10 * unit)
    assert.equal(edit.timeout, 120 * unit)
    assert.match(read(entry), /AGENTS\.md/)
    const accept = new RegExp(groups[event][0].matcher)
    for (const name of [tool, 'write_file']) assert.ok(accept.test(name))
    for (const name of ['read_file', 'run_shell_command', 'other_' + tool])
      assert.ok(!accept.test(name))
    const invoke = (command, data) => {
      const result = run('/bin/sh', ['-c', command], {
        env: {
          PATH: process.env.PATH,
          CLAUDE_PROJECT_DIR: root,
          [client.toUpperCase() + '_PROJECT_DIR']: root,
        },
        input: JSON.stringify({ cwd: root, ...data }),
      })
      return result ? JSON.parse(result) : {}
    }
    put('web app/package.json', '{"dependencies":{"react":"18","next":"16"}}')
    const file = put('web app/page.tsx', 'export const answer=42')
    stub('web app/node_modules/.bin/eslint', "if(args.at(-1)!=='./page.tsx')process.exit(9)")
    stub('web app/node_modules/.bin/tsc', "if(!args.includes('--noEmit'))process.exit(9)")
    stub(
      'web app/node_modules/.bin/vitest',
      "if(!args.includes('related'))process.exit(9);process.exit(7)",
    )
    const begin = invoke(start.command, {
      hook_event_name: 'SessionStart',
      source: 'startup',
    }).hookSpecificOutput
    assert.equal(begin.reloadSkills, undefined)
    assert.match(begin.additionalContext, /hub-nextjs/)
    assert.match(begin.additionalContext, /security-best-practices/)
    assert.ok(existsSync(path('.agents/skills/hub-nextjs/SKILL.md')))
    assert.ok(!existsSync(path('.' + client + '/skills')))
    const data = {
      hook_event_name: event,
      tool_name: tool,
      tool_input: { file_path: 'web app/page.tsx', new_string: "'use server'" },
      tool_response: {},
    }
    const result = invoke(edit.command, data)
    assert.equal(result.hookSpecificOutput.hookEventName, event)
    const out = result.hookSpecificOutput.additionalContext
    assert.match(out, /hub-nextjs.*backend-change-safety/)
    assert.match(out, /OK · eslint/)
    assert.match(out, /OK · tsc/)
    assert.match(result.systemMessage, /FAIL · vitest related · код 7/)
    assert.match(out, /security-threat-model/)
    assert.deepEqual(
      invoke(edit.command, { ...data, tool_response: { error: { message: 'failed' } } }),
      {},
    )
    assert.deepEqual(invoke(edit.command, { ...data, tool_name: 'read_file' }), {})
    const write = invoke(edit.command, {
      ...data,
      tool_name: 'write_file',
      tool_input: { file_path: file, content: 'export const answer=42' },
    })
    assert.match(write.hookSpecificOutput.additionalContext, /OK · eslint/)
    invoke(start.command, { hook_event_name: 'SessionStart', source: 'resume' })
    assert.equal(read(settings), original)
    run(process.execPath, [path('hub.mjs'), 'check'])
  })
}

test('preserve existing client instructions, hooks and disabled Qwen commands', (t) => {
  const { put, init, read, run, path } = fixture(t)
  const custom = { matcher: 'read_file', hooks: [{ type: 'command', command: 'echo local' }] }
  for (const [name, event] of [
    ['gemini', 'AfterTool'],
    ['qwen', 'PostToolUse'],
  ]) {
    put(name.toUpperCase() + '.md', 'project rules')
    put(
      '.' + name + '/settings.json',
      JSON.stringify({ ui: { theme: 'custom' }, hooks: { [event]: [custom] } }),
    )
  }
  init()
  for (const [name, event] of [
    ['gemini', 'AfterTool'],
    ['qwen', 'PostToolUse'],
  ]) {
    const config = JSON.parse(read('.' + name + '/settings.json'))
    assert.equal(config.ui.theme, 'custom')
    assert.deepEqual(config.hooks[event][0], custom)
    assert.equal(config.hooks[event].length, 2)
    assert.equal(read(name.toUpperCase() + '.md'), 'project rules')
  }
  const qwen = JSON.parse(read('.qwen/settings.json'))
  qwen.hooks.PostToolUse[1].hooks[0].enabled = false
  put('.qwen/settings.json', JSON.stringify(qwen))
  run(process.execPath, [path('hub.mjs'), 'sync'])
  assert.deepEqual(JSON.parse(read('.qwen/settings.json')), qwen)
  run(process.execPath, [path('hub.mjs'), 'check'])
})

test('client settings conflicts stop init before any other client is installed', (t) => {
  const { put, path, root } = fixture(t)
  put('.gemini/settings.json', '{"hooks":{"AfterTool":"broken"}}')
  const result = spawnSync(process.execPath, [cli, 'init', root], { encoding: 'utf8' })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /AfterTool/)
  for (const name of ['.codex', '.claude', '.qwen', 'AGENTS.md', 'hub.mjs'])
    assert.ok(!existsSync(path(name)))
})
