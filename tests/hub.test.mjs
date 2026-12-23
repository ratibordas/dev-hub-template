import { shell } from './shell.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname, resolve, delimiter } from 'node:path'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'

const cli = resolve(import.meta.dirname, '../hub.mjs')
const read = (path) => readFileSync(path, 'utf8')
function put(path, text = '') {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hub test '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'my hub')
  const file = (p) => join(root, p)
  function run(script, args, status = 0) {
    const cmd = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8' })
    assert.equal(cmd.status, status, cmd.stdout + cmd.stderr)
    return cmd.stdout + cmd.stderr
  }
  const init = (args = [], status) => run(cli, ['init', root, ...args], status)
  const hub = (cmd, status) => run(file('hub.mjs'), cmd.split(' '), status)
  function loadHook(event, claude = false) {
    const conf = JSON.parse(read(file(claude ? '.claude/settings.json' : '.codex/hooks.json')))
    const command = conf.hooks[event].at(-1).hooks[0].command
    return (input) => {
      const result = shell(command, {
        cwd: root,
        env: { ...process.env, CLAUDE_PROJECT_DIR: root },
        input: JSON.stringify(input),
        encoding: 'utf8',
      })
      assert.equal(result.status, 0, result.stderr)
      if (!result.stdout.trim()) return ''
      const output = JSON.parse(result.stdout).hookSpecificOutput
      assert.equal(output?.hookEventName, event, result.stdout)
      return output.additionalContext
    }
  }
  const hook = (event, input, claude) => loadHook(event, claude)(input)
  return { dir, root, file, init, hub, hook, loadHook }
}

test('dry run, empty project and deterministic sync', (t) => {
  const { root, file, init, hub, hook } = setup(t)
  init(['--dry-run'])
  assert.ok(!existsSync(root))
  init(['--no-claude', '--no-gemini', '--no-qwen'])
  hub('check')
  assert.equal(
    readdirSync(file('.agents/skills'), { withFileTypes: true }).filter((entry) =>
      entry.isDirectory(),
    ).length,
    18,
  )
  for (const dir of ['.claude', '.qwen', '.gemini']) assert.ok(!existsSync(file(dir)))
  assert.ok(existsSync(file('openspec/changes')))
  assert.ok(existsSync(file('openspec/specs')))
  assert.equal(hub('sync --dry-run'), '')
  assert.match(hook('SessionStart', {}), /SpecOps/)
  assert.match(
    hook('PostToolUse', {
      tool_name: 'apply_patch',
      tool_input: { command: '*** Add File: openspec/changes/foo/tasks.md' },
    }),
    /validate/,
  )
})

test('nested app, inherited package manager, scoped Codex and Claude hooks', (t) => {
  const { file, init, hook, hub } = setup(t)
  put(file('package.json'), '{"packageManager":"pnpm@9"}')
  put(
    file('apps/web/package.json'),
    '{"dependencies":{"vue":"3"},"scripts":{"lint":"echo ok","test":"exit 2"}}',
  )
  put(file('apps/api/pyproject.toml'), 'dependencies = ["fastapi", "pytest"]')
  put(file('apps/api/uv.lock'))
  put(file('apps/web/node_modules/mock/go.mod'))
  put(file('apps/api/.env'), 'FAKE_PRIVATE_VALUE')
  init(['--claude'])
  hub('check')
  const map = read(file('.hub/projects.md'))
  assert.match(map, /pnpm run lint/)
  assert.match(map, /uv run --frozen python -m pytest/)
  assert.doesNotMatch(map, /hub-go|FAKE_PRIVATE_VALUE|exit 2/)
  const context = hook('PostToolUse', {
    tool_name: 'apply_patch',
    tool_input: { command: '*** Begin Patch\n*** Update File: apps/web/test.ts\n*** End Patch' },
  })
  assert.match(context, /hub-frontend/)
  assert.doesNotMatch(context, /hub-backend/)
  const api = hook(
    'PostToolUse',
    { tool_name: 'Edit', tool_input: { file_path: file('apps/api/view.py') } },
    true,
  )
  assert.match(api, /hub-backend/)
  assert.match(api, /hub-python/)
  assert.equal(
    hook('PostToolUse', { tool_name: 'Read', tool_input: { file_path: 'apps/api/view.py' } }, true),
    '',
  )
})

test('separate projects stay untouched, including through an aliased parent', (t) => {
  const { dir, root, file, init, hub } = setup(t)
  const api = join(dir, 'api')
  put(join(api, 'go.mod'), 'module api')
  symlinkSync(dir, join(dir, 'alias'), 'junction')
  init(['--project', join(dir, 'alias', 'api')])
  assert.deepEqual(readdirSync(api), ['go.mod'])
  assert.match(read(file('.hub/projects.md')), /\.\.\/api/)
  assert.ok(!read(file('.hub/config.json')).includes(dir))
  assert.ok(existsSync(join(root, '.agents/skills/hub-go/SKILL.md')))
  hub('check')
})

test('sync updates generated skills and preserves custom settings and AGENTS', (t) => {
  const { file, init, hub, hook } = setup(t)
  put(file('AGENTS.md'), 'custom\n')
  const existing = { hooks: [{ type: 'command', command: 'echo test' }] }
  put(
    file('.codex/hooks.json'),
    JSON.stringify({ description: 'mine', hooks: { SessionStart: [existing] } }),
  )
  put(file('go.mod'), 'module test')
  put(file('.agents/skills/custom/SKILL.md'), 'custom')
  init(['--no-auto-sync'])
  rmSync(file('go.mod'))
  put(file('Cargo.toml'), '[workspace]')
  hub('check', 1)
  assert.match(hook('SessionStart', {}), /dry-run/)
  hub('sync --dry-run')
  assert.ok(existsSync(file('.agents/skills/hub-go/SKILL.md')))
  hub('sync')
  assert.ok(!existsSync(file('.agents/skills/hub-go/SKILL.md')))
  assert.ok(existsSync(file('.agents/skills/hub-rust/SKILL.md')))
  assert.match(read(file('AGENTS.md')), /^custom/)
  assert.equal(read(file('.agents/skills/custom/SKILL.md')), 'custom')
  const config = JSON.parse(read(file('.codex/hooks.json')))
  assert.equal(config.description, 'mine')
  assert.deepEqual(config.hooks.SessionStart[0], existing)
  assert.equal(config.hooks.SessionStart.length, 2)
  assert.equal(config.hooks.PostToolUse.length, 1)
  assert.match(
    hook('PostToolUse', {
      tool_name: 'apply_patch',
      tool_input: { command: '*** Update File: src/lib.rs' },
    }),
    /hub-rust/,
  )
  assert.equal(hub('sync --dry-run'), '')
  hub('check')
})

test('local modifications stop sync before stale files or map change', (t) => {
  const { file, init, hub } = setup(t)
  put(file('Chart.yaml'))
  put(file('dbt_project.yml'))
  put(file('Dockerfile'))
  put(file('main.tf'))
  init()
  const before = read(file('.hub/projects.md'))
  for (const key of ['terraform', 'helm', 'dbt', 'docker']) assert.ok(before.includes('hub-' + key))
  const skill = file('.agents/skills/hub-helm/SKILL.md')
  put(skill, 'local')
  rmSync(file('Chart.yaml'))
  assert.match(hub('sync', 2), /hub-helm/)
  assert.equal(read(skill), 'local')
  assert.equal(read(file('.hub/projects.md')), before)
})

test('broken JSON, collisions and symlinks fail before writing', (t) => {
  const { dir, file, init } = setup(t)
  put(file('package.json'), '{')
  init([], 2)
  put(file('package.json'), '{}')
  put(file('.agents/skills/hub-node/SKILL.md'), 'custom')
  init([], 2)
  rmSync(file('.agents/skills/hub-node/SKILL.md'))
  symlinkSync(dir, file('.codex'), 'junction')
  init([], 2)
  assert.ok(!existsSync(join(dir, 'hooks.json')))
  assert.ok(!existsSync(file('AGENTS.md')))
  assert.ok(!existsSync(file('.hub')))
})

test('audit catches unfinished archive and ignores open tasks in live changes', (t) => {
  const { file, init, hub } = setup(t)
  init()
  put(file('openspec/changes/new/tasks.md'), '- [ ] pending')
  hub('check')
  put(file('openspec/changes/archive/old/tasks.md'), '- [ ] pending')
  put(file('openspec/specs/old/spec.md'), '## Purpose\nTBD - fill in')
  const result = hub('check', 1)
  assert.match(result, /tasks.md/)
  assert.match(result, /spec.md/)
})

test('explicit --auto-sync preserves edited skills', (t) => {
  const { file, init, hub, hook } = setup(t)
  init(['--auto-sync'])
  put(file('go.mod'), 'module test')
  assert.match(hook('SessionStart', {}), /hub-go/)
  hub('check')
  const skill = file('.agents/skills/hub-go/SKILL.md')
  assert.ok(existsSync(skill))
  assert.equal(hub('sync --dry-run'), '')
  put(skill, 'custom')
  rmSync(file('go.mod'))
  assert.match(hub('hook start'), /systemMessage/)
  assert.equal(read(skill), 'custom')
})

test(
  'the published OpenSpec example survives validation and archive',
  { skip: !process.env.TEST_OPENSPEC },
  (t) => {
    const { file, init, hub, root } = setup(t)
    init()
    function spec(...args) {
      const result = spawnSync(process.env.TEST_OPENSPEC, args, {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, OPENSPEC_TELEMETRY: '0', XDG_CONFIG_HOME: file('.config') },
      })
      assert.equal(result.status, 0, result.stdout + result.stderr)
      return result.stdout
    }
    const id = 'language-switch'
    spec('new', 'change', id)
    const details = JSON.parse(spec('instructions', 'proposal', '--change', id, '--json'))
    assert.match(details.context, /SPECOPS.md/)
    const folder = 'openspec/changes/' + id
    put(
      file(folder + '/proposal.md'),
      '## Why\n\nUsers need to keep the selected language when they reload the application.\n\n## What Changes\n\n- Persist language.\n\n## Impact\n\n- UI\n',
    )
    put(file(folder + '/tasks.md'), '- [x] 1.1 Validate example')
    const delta = read(file('rules/specops.md')).split('```markdown\n')[1].split('```')[0]
    put(file(folder + '/specs/language/spec.md'), delta)
    spec('validate', id, '--strict')
    spec('archive', id, '--yes')
    hub('check', 1)
    const path = file('openspec/specs/language/spec.md')
    put(
      path,
      read(path).replace(
        /^TBD.*$/m,
        'Users keep their language choice when reloading the page in the current browser.',
      ),
    )
    spec('validate', '--specs', '--strict')
    spec('validate', '--archived', '--strict')
    hub('check')
  },
)

test('drop projects into the shipped hub and use preloaded hooks on the first turn', (t) => {
  const { file, loadHook } = setup(t)
  for (const name of [
    '.hub',
    '.codex',
    '.agents',
    '.claude',
    '.gemini',
    '.qwen',
    'GEMINI.md',
    'QWEN.md',
    'AGENTS.md',
    'CLAUDE.md',
    'hub.mjs',
    'SPECOPS.md',
    'WORKFLOW.md',
    'docs',
    'openspec/config.yaml',
    'rules',
  ]) {
    cpSync(join(dirname(cli), name), file(name), { recursive: true })
  }
  const config = read(file('.codex/hooks.json'))
  const start = loadHook('SessionStart')
  const edit = loadHook('PostToolUse')
  put(file('api/go.mod'), 'module example')
  put(file('web app/package.json'), '{"dependencies":{"react":"18"}}')
  const patch = (path) =>
    edit({ tool_name: 'apply_patch', tool_input: { command: '*** Update File: ' + path } })
  assert.match(start({ source: 'startup' }), /hub-go/)
  assert.ok(existsSync(file('.agents/skills/hub-go/SKILL.md')))
  assert.match(read(file('.hub/projects.md')), /web app/)
  assert.match(patch('api/main.go'), /hub-go/)
  assert.match(patch('web app/app.tsx'), /hub-frontend/)
  assert.deepEqual(readdirSync(file('api')), ['go.mod'])
  assert.deepEqual(readdirSync(file('web app')), ['package.json'])
  rmSync(file('api/go.mod'))
  put(file('api/pyproject.toml'), 'dependencies = ["fastapi"]')
  start({ source: 'resume' })
  assert.ok(!existsSync(file('.agents/skills/hub-go/SKILL.md')))
  assert.match(patch('api/main.py'), /hub-backend/)
  assert.doesNotMatch(patch('api/main.go'), /hub-go/)
  assert.equal(read(file('.codex/hooks.json')), config)
  assert.doesNotMatch(start({ source: 'startup' }), /обновлён/)
})

test('startup isolates invalid package manifests and retries on the next session', (t) => {
  const { file, init, hub, hook } = setup(t)
  init()
  put(file('api/go.mod'))
  put(file('web/package.json'), '{"private":"NEVER_PRINT",')
  const out = hub('hook start')
  assert.match(out, /web\/package.json/)
  assert.doesNotMatch(out, /NEVER_PRINT/)
  assert.ok(existsSync(file('.agents/skills/hub-go/SKILL.md')))
  hub('check', 2)
  put(file('web/package.json'), '{"dependencies":{"vue":"3"}}')
  assert.match(hook('SessionStart', {}), /hub-frontend/)
  hub('check')
})

test('explicit project roots each get the full scan depth', (t) => {
  const { file, init, hook } = setup(t)
  init()
  put(file('app/nested/go.mod'))
  put(file('app/nested/deep/Cargo.toml'))
  for (const projects of [
    ['.', 'app'],
    ['app', '.'],
  ]) {
    put(
      file('.hub/config.json'),
      JSON.stringify({ ...JSON.parse(read(file('.hub/config.json'))), projects, depth: 1 }),
    )
    const context = hook('SessionStart', {})
    assert.match(context, /hub-go/)
    assert.doesNotMatch(context, /hub-rust/)
    assert.equal(read(file('.hub/projects.md')).match(/app\/nested/g).length, 1)
  }
})

test('old hook arguments migrate once without changing unrelated hooks', (t) => {
  const { file, init, hub, hook } = setup(t)
  put(file('go.mod'))
  init()
  const path = file('.codex/hooks.json')
  const original = read(path)
  const old = original.replace('"timeout": 120', '"timeout": 10')
  assert.notEqual(old, original)
  put(path, old)
  hook('SessionStart', {})
  assert.equal(read(path), original)
  put(path, old.replace('hook edit;', 'hook edit go;'))
  assert.notEqual(read(path), original)
  hook('SessionStart', {})
  assert.equal(read(path), original)
  hub('check')
  for (const name of ['setup.py', 'compose.yaml', 'uv.lock', 'example.tf.json']) {
    assert.match(
      hook('PostToolUse', {
        tool_name: 'apply_patch',
        tool_input: { command: '*** Add File: ' + name },
      }),
      /манифест/,
    )
  }
})

test('framework-specific guidance from the first edit stays within the project', (t) => {
  const { file, init, hook, hub } = setup(t)
  init(['--claude'])
  const edit = (path) =>
    hook('PostToolUse', {
      tool_name: 'apply_patch',
      tool_input: { command: '*** Update File: ' + path },
    })
  put(file('admin/manage.py'))
  put(file('admin/requirements.txt'), 'Django>=5.2\n# fastapi')
  put(file('api/pyproject.toml'), '[project]\ndependencies = ["fastapi[standard]>=0.110"]')
  put(
    file('tasks/package.json'),
    JSON.stringify({
      dependencies: { fastify: '5' },
      devDependencies: { typescript: '6' },
      scripts: { typecheck: 'tsc --noEmit', test: 'exit 1' },
    }),
  )
  put(file('store/package.json'), JSON.stringify({ dependencies: { next: '16', react: '19' } }))
  put(file('store/tsconfig.json'), '{}')
  put(file('widget/package.json'), JSON.stringify({ dependencies: { react: '19' } }))
  put(file('svc/go.mod'), 'module svc')
  const context = hook('SessionStart', {})
  for (const key of [
    'python',
    'django',
    'fastapi',
    'typescript',
    'node',
    'react',
    'nextjs',
    'go',
  ]) {
    assert.ok(context.includes('hub-' + key), key)
    for (const target of ['.agents', '.claude']) {
      const body = read(file(target + '/skills/hub-' + key + '/SKILL.md'))
      assert.match(body, new RegExp('name: hub-' + key + '\\n'))
      assert.doesNotMatch(body, /exit 1/)
    }
  }
  const migration = edit('admin/users/migrations/0002_index.py')
  assert.match(migration, /hub-django.*sqlmigrate/)
  assert.match(migration, /backend-change-safety/)
  assert.doesNotMatch(migration, /hub-fastapi/)
  assert.match(edit('api/routes.py'), /hub-fastapi.*response_model/)
  assert.doesNotMatch(edit('api/routes.py'), /hub-django/)
  assert.match(edit('tasks/src/worker.ts'), /hub-typescript/)
  assert.match(edit('tasks/src/worker.ts'), /hub-node/)
  assert.match(edit('tasks/src/worker.ts'), /backend-change-safety/)
  assert.match(edit('store/app/api/items/route.ts'), /backend-change-safety/)
  assert.match(edit('store/app/api/items/route.ts'), /hub-nextjs/)
  assert.doesNotMatch(edit('store/app/api/items/route.ts'), /frontend-change-safety/)
  assert.match(edit('store/app/page.tsx'), /frontend-change-safety/)
  assert.match(edit('store/app/page.tsx'), /hub-react/)
  assert.match(edit('store/app/page.tsx'), /hub-nextjs/)
  assert.doesNotMatch(
    edit('widget/src/form.jsx'),
    /hub-nextjs|hub-typescript|backend-change-safety/,
  )
  assert.match(edit('svc/service.go'), /hub-go.*-race/)
  assert.ok(existsSync(file('rules/backend-change-safety/references/postgres-ddl.md')))
  assert.ok(existsSync(file('rules/backend-change-safety/references/dbt.md')))
  assert.match(read(file('.agents/skills/frontend-change-safety/SKILL.md')), /Microsoft Edge/)
  assert.ok(existsSync(file('.agents/skills/openspec/references/project-config.md')))
  assert.equal(hub('sync --dry-run'), '')
  hub('check')
})

test('recognize standard entry points without lockfiles and ignore unrelated package names', (t) => {
  const { file, init, hook } = setup(t)
  put(file('django/manage.py'))
  put(file('service/requirements-dev.txt'), 'fastapi-utils\n# django')
  put(file('client/tsconfig.json'), '{}')
  put(file('client/package.json'), '{"scripts":{"lint":"eslint ."}}')
  put(file('bare/go.mod'), 'module demo')
  put(file('site/next.config.mjs'))
  init()
  const scopes = JSON.parse(read(file('.hub/generated.json'))).scopes
  const keys = (dir) => scopes.find((s) => s.path === dir).keys
  assert.ok(keys('django').includes('django'))
  assert.deepEqual(keys('service'), ['python'])
  assert.ok(keys('client').includes('typescript'))
  assert.ok(keys('site').includes('nextjs'))
  assert.ok(!keys('bare').includes('react'))
  assert.match(
    hook('PostToolUse', { tool_name: 'Write', tool_input: { file_path: 'client/tsconfig.json' } }),
    /hub-typescript/,
  )
})

test('nested tsconfig inherits UI checks, an independent package has its own scope', (t) => {
  const { file, init, hook } = setup(t)
  put(file('web/package.json'), '{"dependencies":{"next":"16"}}')
  put(file('web/src/tsconfig.json'), '{}')
  put(file('web/src/api/package.json'), '{"dependencies":{"express":"5"}}')
  init()
  const edit = (path) => hook('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: path } })
  assert.match(edit('web/src/app/page.tsx'), /hub-react/)
  assert.match(edit('web/src/app/page.tsx'), /hub-typescript/)
  assert.match(edit('web/src/app/api/route.ts'), /backend-change-safety/)
  assert.doesNotMatch(edit('web/src/api/service.js'), /hub-react|hub-nextjs/)
})

test('oversize manifest stays local and does not block other projects', (t) => {
  const { file, init, hub } = setup(t)
  init()
  put(file('giant/package.json'), 'A'.repeat(1024 * 1024 + 1))
  put(file('svc/go.mod'))
  const result = hub('hook start')
  assert.match(result, /1 МиБ/)
  assert.match(result, /hub-go/)
  assert.doesNotMatch(result, /AAAAAA/)
})

test('Claude refreshes newly generated profiles once and preserves hook definitions', (t) => {
  const { file, init, root } = setup(t)
  init(['--claude'])
  const settings = read(file('.claude/settings.json'))
  const cmd = JSON.parse(settings).hooks.SessionStart[0].hooks[0].command
  const start = () =>
    JSON.parse(
      spawnSync('sh', ['-c', cmd], {
        cwd: root,
        env: { ...process.env, CLAUDE_PROJECT_DIR: root },
        encoding: 'utf8',
        input: '{}',
      }).stdout,
    ).hookSpecificOutput
  put(file('web/package.json'), '{"dependencies":{"next":"16"}}')
  assert.equal(start().reloadSkills, true)
  assert.equal(start().reloadSkills, undefined)
  assert.equal(read(file('.claude/settings.json')), settings)
})

test('stack hooks isolate changed lines by file and never echo code', (t) => {
  const { file, init, hook } = setup(t)
  put(file('web/package.json'), '{"dependencies":{"next":"16","typescript":"6"}}')
  put(file('api/requirements.txt'), 'fastapi')
  put(file('admin/manage.py'))
  put(file('go/go.mod'))
  init(['--claude'])
  const patch = [
    '*** Begin Patch',
    '*** Update File: web/app/save.ts',
    '+"use server";',
    '+const sample = "PRIVATE_VALUE"',
    '*** Update File: web/Button.tsx',
    '+useEffect(() => {}, [])',
    '*** Update File: api/users.py',
    '-except Exception:',
    '+requests.get(url)',
    '*** Update File: go/api/service.go',
    '+ctx := context.Background()',
    '*** End Patch',
  ].join('\n')
  const out = hook('PostToolUse', { tool_name: 'apply_patch', tool_input: { command: patch } })
  assert.match(out, /hub-fastapi.*async def/)
  assert.match(out, /hub-nextjs.*backend-change-safety/)
  assert.match(out, /hub-react.*cleanup/)
  assert.match(out, /hub-go.*дедлайн/)
  assert.doesNotMatch(out, /PRIVATE_VALUE|широкий перехват/)
  const write = (path, content) =>
    hook('PostToolUse', { tool_name: 'Write', tool_input: { file_path: path, content } }, true)
  assert.match(write('web/a.ts', 'a as any'), /обход типизации/)
  assert.match(write('web/build.ts', 'readFileSync(p)'), /синхронную операцию/)
  assert.match(write('admin/models.py', 'query.select_for_update()'), /TransactionTestCase/)
  assert.match(write('api/users.py', 'except Exception:'), /широкий перехват/)
})

test('new hubs ship a usable guide with the shared review skills, including Codex-only hubs', (t) => {
  const { file, init, hook, hub } = setup(t)
  init(['--no-claude', '--no-qwen', '--no-gemini'])
  const guide = read(file('README.md'))
  assert.doesNotMatch(guide, /template-only|RESEARCH\.md|AUDIT\.md/)
  for (const [, link] of guide.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    if (!link.startsWith('https://')) assert.ok(existsSync(file(link)), link)
  }
  const start = hook('SessionStart', {})
  for (const name of ['hub-find-bugs', 'hub-security-review']) {
    assert.ok(start.includes(name))
    assert.ok(guide.includes('.agents/skills/' + name + '/SKILL.md'))
    const skillPath = '.agents/skills/' + name + '/SKILL.md'
    assert.equal(read(file(skillPath)), read(join(dirname(cli), skillPath)))
  }
  put(file('README.md'), 'local guide')
  hub('sync')
  assert.equal(read(file('README.md')), 'local guide')
})

test('install alongside a project README without replacing local docs', (t) => {
  const { file, init, hub } = setup(t)
  put(file('README.md'), 'private project guide')
  init(['--dry-run'])
  assert.ok(!existsSync(file('DEV-HUB.md')))
  init()
  assert.equal(read(file('README.md')), 'private project guide')
  assert.ok(read(file('DEV-HUB.md')).includes('node hub.mjs check'))
  for (const name of ['hub-find-bugs', 'hub-security-review']) {
    const path = '/skills/' + name + '/SKILL.md'
    assert.equal(read(file('.claude' + path)), read(file('.agents' + path)))
  }
  hub('check')
})

test('preserve a pre-existing second guide and never propagate custom project docs', (t) => {
  const { file, init, hub } = setup(t)
  put(file('README.md'), 'custom project README')
  put(file('DEV-HUB.md'), 'custom hub guide')
  init()
  hub('init another')
  assert.equal(read(file('README.md')), 'custom project README')
  assert.equal(read(file('DEV-HUB.md')), 'custom hub guide')
  assert.ok(!existsSync(file('../another/README.md')))
})
