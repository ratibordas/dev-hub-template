import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, win32, resolve } from 'node:path'
import { inside, portable } from '../.hub/paths.mjs'
import { dockerCommand, containerTools } from '../.hub/docker.mjs'
import { shell } from './shell.mjs'

test('Windows path boundaries, drives, UNC shares and Docker arguments', () => {
  const root = 'D:\\my hub, QA'
  const cwd = root + '\\web'
  assert.ok(inside(root, cwd, win32))
  assert.ok(!inside(root, root + '2\\web', win32))
  assert.ok(!inside(root, 'C:\\my hub, QA\\web', win32))
  assert.ok(!inside(root, cwd + '\\..\\..\\other', win32))
  assert.ok(inside('\\\\server\\share', '\\\\server\\share\\api', win32))
  assert.equal(portable('src\\app\\page.tsx', win32), 'src/app/page.tsx')
  const temp = 'C:\\Temp\\checker'
  const backend = { docker: 'C:\\docker.exe', prefix: [] }
  const task = { root, cwd, bin: root + '\\node_modules\\.bin\\tsc' }
  const cmd = dockerCommand(
    backend,
    task,
    temp,
    ['--tsBuildInfoFile', temp + '\\info', './file & name.ts'],
    { HOME: temp, PATH: 'do-not-copy' },
    win32,
  )
  assert.ok(cmd.argv.includes('type=bind,"src=' + root + '",dst=/project,readonly'))
  for (const arg of [
    '/project/web',
    '/tmp/info',
    './file & name.ts',
    '--network=none',
    '--read-only',
    '--pull=never',
    '/project/node_modules/.bin/tsc',
    'HOME=/tmp',
  ])
    assert.ok(cmd.argv.includes(arg), arg)
  assert.ok(!cmd.argv.join(' ').includes('do-not-copy'))
  const scan = dockerCommand(
    backend,
    { ...task, bin: 'semgrep', kind: 'semgrep' },
    temp,
    ['scan'],
    {},
    win32,
  )
  assert.ok(!scan.argv.join(' ').includes(root))
  assert.throws(() => dockerCommand(backend, { ...task, bin: 'E:\\tool' }, temp, [], {}, win32))
})

test('Docker fallback does not execute host tools when isolation is unavailable', () => {
  const old = process.env.DEV_HUB_RUNNER
  try {
    process.env.DEV_HUB_RUNNER = 'docker'
    const backend = containerTools(() => undefined)
    assert.equal(backend.lookup('node'), undefined)
    assert.match(backend.skip, /Docker/)
  } finally {
    if (old === undefined) delete process.env.DEV_HUB_RUNNER
    else process.env.DEV_HUB_RUNNER = old
  }
})

test('six clients on the host shell discover new projects, handle native paths and request review once', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "Dev Hub QA ' & ")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cli = resolve(import.meta.dirname, '../hub.mjs')
  const init = spawnSync(process.execPath, [cli, 'wizard', root, '--json', '--apply'], {
    input: '{"checks":["tests"]}',
    encoding: 'utf8',
  })
  assert.equal(init.status, 0, init.stderr)
  const read = (name) => readFileSync(join(root, name), 'utf8')
  const api = join(root, 'team space', 'orders')
  mkdirSync(api, { recursive: true })
  writeFileSync(join(api, 'package.json'), '{"name":"orders"}')
  const file = join(api, 'order.js')
  writeFileSync(file, 'module.exports = 1')
  writeFileSync(
    join(api, 'order.test.js'),
    "require('node:assert/strict').equal(require('./order'),1)",
  )
  const env = {
    ...process.env,
    CLAUDE_PROJECT_DIR: root,
    GEMINI_PROJECT_DIR: root,
    QWEN_PROJECT_DIR: root,
  }
  for (const [id, tool] of Object.entries({
    codex: 'apply_patch',
    claude: 'Edit',
    gemini: 'replace',
    qwen: 'edit',
    antigravity: 'edit_file',
    kimi: 'Edit',
  })) {
    const ag = id === 'antigravity',
      kimi = id === 'kimi'
    const config = JSON.parse(
      read(
        ag
          ? '.agents/hooks.json'
          : kimi
            ? '.hub/kimi/kimi.plugin.json'
            : id === 'codex'
              ? '.codex/hooks.json'
              : '.' + id + '/settings.json',
      ),
    )
    function run(event) {
      const group = ag
        ? config['dev-hub'][event][0]
        : kimi
          ? config.hooks.find((h) => h.event === event)
          : config.hooks[event][0]
      const command = (group.hooks?.[0] ?? group).command
      if (group.matcher) assert.match(tool, new RegExp(group.matcher))
      const input = JSON.stringify(
        ag
          ? {
              conversationId: id,
              hookEventName: event,
              cwd: root,
              toolCall: { name: tool, args: { Path: file } },
            }
          : {
              session_id: id,
              cwd: root,
              hook_event_name: event,
              tool_name: tool,
              tool_input:
                id === 'codex'
                  ? {
                      command:
                        '*** Begin Patch\r\n*** Update File: ' + file + '\r\n*** End Patch\r\n',
                    }
                  : { path: file },
            },
      )
      const cwd = kimi ? join(root, '.hub/kimi') : root
      if (process.platform === 'win32' && event === 'SessionStart') {
        const ps = spawnSync(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
          { cwd, env, input, encoding: 'utf8' },
        )
        assert.equal(ps.status, 0, id + ' ' + ps.stderr)
        assert.match(ps.stdout, /hub-node/, id)
      }
      const r = shell(command, { cwd, env, input, encoding: 'utf8' })
      assert.equal(r.status, 0, id + ' ' + r.stderr)
      return r.stdout
    }
    assert.match(run('SessionStart'), /hub-node/, id)
    assert.match(read('.hub/projects.md'), /team space\/orders/)
    assert.match(read('.agents/skills/hub-node/SKILL.md'), /hub-node/)
    const out = run(id === 'gemini' ? 'AfterTool' : 'PostToolUse')
    assert.match(
      out,
      process.env.REQUIRE_CHECKS === '1' ? /OK · node --test/ : /(OK|SKIP) · node --test/,
      id + ' ' + out,
    )
    const stop = id === 'gemini' ? 'AfterAgent' : 'Stop'
    assert.match(run(stop), /gstack-review/, id)
    assert.doesNotMatch(run(stop), /gstack-review/, id)
  }
})
