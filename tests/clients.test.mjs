import { shell } from './shell.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const source = join(import.meta.dirname, '..', 'hub.mjs')
function setup(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'six clients ')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, "team's hub")
  const managed = join(temp, 'installed plugin')
  const file = (name) => join(root, name)
  const get = (name) => readFileSync(file(name), 'utf8')
  const put = (name, text) => {
    mkdirSync(dirname(file(name)), { recursive: true })
    writeFileSync(file(name), text)
  }
  function exec(bin, args, cwd, input = '', status = 0) {
    const result = spawnSync(bin, args, {
      cwd,
      input,
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: temp },
    })
    assert.equal(result.status, status, result.stderr + result.stdout)
    return result.stdout
  }
  const wizard = (answers, apply = true) =>
    JSON.parse(
      exec(
        process.execPath,
        [source, 'wizard', root, '--json', ...(apply ? ['--apply'] : [])],
        temp,
        JSON.stringify(answers),
      ),
    )
  const hub = (cmd, status = 0) => exec(process.execPath, [file('hub.mjs'), cmd], root, '', status)
  function hook(id, event, fields = {}) {
    const ag = id === 'antigravity'
    let command, matcher
    if (ag) {
      const group = JSON.parse(get('.agents/hooks.json'))['dev-hub']
      const entry = group[event][0]
      matcher = entry.matcher
      command = (entry.hooks?.[0] ?? entry).command
    } else {
      if (!existsSync(managed)) cpSync(file('.hub/kimi'), managed, { recursive: true })
      const entry = JSON.parse(readFileSync(join(managed, 'kimi.plugin.json'), 'utf8')).hooks.find(
        (h) => h.event === event,
      )
      command = entry.command
      matcher = entry.matcher
    }
    if (event === 'PostToolUse')
      assert.match(ag ? fields.toolCall.name : fields.tool_name, new RegExp(matcher))
    const data = ag
      ? {
          conversationId: 'sid',
          hookEventName: event,
          workspacePaths: [root],
          cwd: root,
          ...fields,
        }
      : { session_id: 'sid', hook_event_name: event, cwd: root, ...fields }
    const result = shell(command, {
      cwd: ag ? root : managed,
      env: { ...process.env, TMPDIR: temp },
      input: JSON.stringify(data),
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    const out = result.stdout
    return JSON.parse(out || '{}')
  }
  return { root, file, get, put, wizard, hub, hook, exec, temp }
}

for (const id of ['antigravity', 'kimi']) {
  test(
    id + ' runs the generated commands, detects new projects and reports red then green tests',
    (t) => {
      const { root, file, get, put, wizard, hub, hook } = setup(t)
      const ag = id === 'antigravity'
      const settings = { agents: [id], checks: ['tests'] }
      assert.deepEqual(wizard(settings, false).agents, [id])
      assert.equal(existsSync(root), false)
      assert.equal(wizard(settings).setup.length, 1)
      assert.equal(existsSync(file('.codex')), false)
      assert.equal(existsSync(file('.gemini')), false)
      assert.equal(existsSync(file('.agents/hooks.json')), ag)
      assert.equal(existsSync(file('.hub/kimi/kimi.plugin.json')), !ag)
      assert.match(get('.agents/skills/openspec/SKILL.md'), /name: openspec/)
      put('api/package.json', '{"name":"api","private":true}')
      put('api/cost.js', 'module.exports = 1')
      put(
        'api/cost.test.js',
        "require('node:assert/strict').equal(require('./cost'),2,'DO_NOT_ECHO')",
      )
      assert.ok(!existsSync(file('.agents/skills/hub-node/SKILL.md')))
      const start = hook(id, 'SessionStart')
      const hint = ag
        ? start.injectSteps[0].systemMessage.systemMessage
        : start.hookSpecificOutput.additionalContext
      assert.match(hint, /hub-node/)
      assert.match(get('.hub/projects.md'), /api/)
      assert.match(get('.agents/skills/hub-node/SKILL.md'), /name: hub-node/)
      const edit = (create) => {
        const event = ag
          ? {
              toolCall: {
                name: create ? 'write_file' : 'edit_file',
                args: {
                  Path: file('api/cost.js'),
                  [create ? 'Content' : 'Replacement']: 'PRIVATE_INPUT',
                },
              },
              result: 'written',
              error: '',
            }
          : {
              tool_name: create ? 'Write' : 'Edit',
              tool_input: {
                path: 'api/cost.js',
                [create ? 'content' : 'new_string']: 'PRIVATE_INPUT',
              },
              tool_output: 'written',
            }
        const result = hook(id, 'PostToolUse', event)
        const msg = ag ? result.overwriteResult : result.hookSpecificOutput.updatedToolOutput
        assert.match(msg, /^written\n/)
        assert.doesNotMatch(msg, /DO_NOT_ECHO|PRIVATE_INPUT/)
        return msg
      }
      const first = edit(true)
      const unavailable = first.includes('SKIP · node --test') && process.env.REQUIRE_CHECKS !== '1'
      assert.match(
        first,
        unavailable
          ? /SKIP · node --test · (Docker|local Docker|start local Docker)/
          : /FAIL · node --test/,
      )
      put('api/cost.js', 'module.exports = 2')
      assert.match(edit(false), unavailable ? /SKIP · node --test/ : /OK · node --test/)
      if (ag) assert.equal(hook(id, 'Stop', { fullyIdle: false }).decision, 'stop')
      const stop = hook(
        id,
        'Stop',
        ag
          ? { fullyIdle: true, terminationReason: 'NO_TOOL_CALL', executionNum: 0 }
          : { stop_hook_active: false },
      )
      const notes = ag ? stop.reason : stop.hookSpecificOutput.permissionDecisionReason
      assert.equal(
        ag ? stop.decision : stop.hookSpecificOutput.permissionDecision,
        ag ? 'continue' : 'deny',
      )
      for (const skill of ['gstack-review', 'cloudflare-security-audit']) {
        assert.ok(notes.includes('.agents/skills/' + skill + '/SKILL.md'))
        assert.ok(existsSync(file('.agents/skills/' + skill + '/SKILL.md')))
      }
      assert.deepEqual(hook(id, 'Stop'), ag ? { decision: 'stop' } : {})
      edit(false)
      assert.deepEqual(
        hook(id, 'Stop', ag ? { continuationActive: true } : { stop_hook_active: true }),
        ag ? { decision: 'stop' } : {},
      )
      assert.deepEqual(hook(id, 'Stop'), ag ? { decision: 'stop' } : {})
      hub('check')
    },
  )
}

test('Antigravity respects disabled hooks, preserves independent entries and ignores failed edits or cancellation', (t) => {
  const { put, get, wizard, hook, hub } = setup(t)
  const file = '.agents/hooks.json'
  const custom = { SessionStart: [{ command: 'echo custom' }] }
  put(file, JSON.stringify({ other: custom }))
  wizard({ checks: [] })
  const groups = JSON.parse(get(file))
  assert.deepEqual(groups.other, custom)
  assert.ok(!new RegExp(groups['dev-hub'].PostToolUse[0].matcher).test('read_file'))
  const data = { toolCall: { name: 'edit_file', args: { Path: 'app.js' } } }
  assert.deepEqual(hook('antigravity', 'PostToolUse', { ...data, error: 'write failed' }), {})
  assert.equal(hook('antigravity', 'Stop').decision, 'stop')
  hook('antigravity', 'PostToolUse', data)
  assert.equal(hook('antigravity', 'Stop', { terminationReason: 'USER_CANCELED' }).decision, 'stop')
  assert.equal(hook('antigravity', 'Stop').decision, 'stop')
  groups['dev-hub'].enabled = false
  put(file, JSON.stringify(groups))
  hub('check')
  groups['dev-hub'].Stop[0].command = 'echo changed'
  put(file, JSON.stringify(groups))
  hub('sync', 2)
  assert.deepEqual(JSON.parse(get(file)), groups)
})

test('Kimi plugin only acts in the bound directory, scope changes after moving the hub', (t) => {
  const { file, root, put, get, hook, hub, wizard } = setup(t)
  wizard({ agents: ['kimi'] })
  const name = '.hub/kimi/kimi.plugin.json'
  const original = get(name)
  assert.ok(!original.includes(root))
  put('other/hub.mjs', "throw Error('must not run')")
  put('other/.hub/config.json', '{"kimi":true}')
  assert.deepEqual(hook('kimi', 'SessionStart', { cwd: file('other') }), {})
  assert.deepEqual(hook('kimi', 'SessionStart', { cwd: '' }), {})
  put(name, readFileSync(join(import.meta.dirname, '../.hub/kimi/kimi.plugin.json'), 'utf8'))
  hub('sync')
  assert.equal(get(name), original)
  put(name, '{"name":"personal"}')
  hub('sync', 2)
  assert.equal(get(name), '{"name":"personal"}')
})

test('six clients by default, opt-outs and step-by-step wizard remain independent', (t) => {
  const { exec, temp, root, wizard, file } = setup(t)
  assert.deepEqual(wizard({}, false).agents, [
    'codex',
    'claude',
    'gemini',
    'qwen',
    'antigravity',
    'kimi',
  ])
  const preview = exec(
    process.execPath,
    [source, 'wizard', root, '--dry-run'],
    temp,
    'antigravity,kimi\n\n\n\n\n\n\n\n\n',
  )
  assert.match(preview, /antigravity, kimi/)
  assert.match(preview, /plugins install/)
  assert.ok(!existsSync(root))
  exec(process.execPath, [source, 'init', root, '--no-antigravity', '--no-kimi'], temp)
  for (const path of ['.agents/hooks.json', '.hub/kimi']) assert.ok(!existsSync(file(path)))
  for (const path of [
    '.codex/hooks.json',
    '.claude/settings.json',
    '.gemini/settings.json',
    '.qwen/settings.json',
  ])
    assert.ok(existsSync(file(path)))
})
