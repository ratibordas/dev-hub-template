import { portable } from './.hub/paths.mjs'
import { dependencyGraph } from './.hub/project-config.mjs'
import {
  lockSession,
  beginSession,
  sessionState,
  changeSnapshot,
  sessionChanges,
  saveSession,
} from './.hub/session.mjs'
import { assessRisk, combineReviews, readiness } from './.hub/evidence.mjs'
import { rehearse } from './.hub/rehearse.mjs'
import {
  tools,
  antigravityConfig,
  kimiConfig,
  normalizeEvent,
  startOutput,
  editOutput,
  stopOutput,
} from './.hub/clients.mjs'
import { wizard, defaults, validateConfig } from './.hub/wizard.mjs'
import { queueReview, finishReview } from './.hub/review.mjs'
import { checkFiles } from './.hub/checks.mjs'
import { createHash } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { editHints, isManifest, profiles, scan } from './.hub/profiles.mjs'

const home = import.meta.dirname
const read = (file) => readFileSync(file, 'utf8')
const digest = (data) => createHash('sha256').update(data).digest('hex')
const json = (value) => JSON.stringify(value, null, 2) + '\n'
const stat = (file) => lstatSync(file, { throwIfNoEntry: false })
const security = {
  'security-best-practices': [
    'golang-general-backend-security',
    'javascript-express-web-server-security',
    'javascript-general-web-frontend-security',
    'javascript-jquery-web-frontend-security',
    'javascript-typescript-nextjs-web-server-security',
    'javascript-typescript-react-web-frontend-security',
    'javascript-typescript-vue-web-frontend-security',
    'python-django-web-server-security',
    'python-fastapi-web-server-security',
    'python-flask-web-server-security',
  ],
  'security-threat-model': ['prompt-template', 'security-controls-and-assets'],
}
const securityGuide =
  'Обязательно применяй security-best-practices до и после правок кода. Для прав доступа, входных данных, зависимостей и границ доверия также примени security-threat-model и hub-security-review в пределах изменения.'
const skills = [
  ...Object.keys(security),
  'openspec',
  'frontend-change-safety',
  'openspec-propose',
  'openspec-explore',
  'openspec-apply-change',
  'openspec-update-change',
  'openspec-sync-specs',
  'openspec-verify-change',
  'openspec-archive-change',
  'hub-wizard',
  'cloudflare-security-audit',
  'gstack-review',
  'hub-review',
  'hub-find-bugs',
  'hub-security-review',
  'hub-adr',
]
const guides = Object.keys(profiles).filter((key) => !profiles[key].advice)
const commands = ['propose', 'explore', 'apply', 'update', 'sync', 'verify', 'archive']
const configFile = '.hub/config.json'
const stateFile = '.hub/generated.json'
const mapFile = '.hub/projects.md'

function targetPath(path) {
  if (stat(path)?.isSymbolicLink()) throw Error('Каталог назначения является ссылкой')
  if (stat(path)) return realpathSync(path)
  if (dirname(path) === path) throw Error('Unavailable drive or root')
  return join(targetPath(dirname(path)), basename(path))
}

function safePath(root, name) {
  let file = root
  for (const part of name.split('/')) {
    if (!part || part === '.' || part === '..' || part.includes('\\'))
      throw Error('Некорректный путь ' + name)
    file = join(file, part)
    if (stat(file)?.isSymbolicLink()) throw Error('Ссылка в пути назначения ' + name)
  }
  return file
}

function inventory(rows) {
  const keys = Object.keys(profiles).filter((key) => rows.some((r) => r.found[key]))
  const lines = [
    '# Карта проектов',
    '',
    'При включённом autoSync карта обновляется в начале сессии. Пути относительно хаба. Перед запуском проверь команды по CI и README проекта.',
    '',
    '| Каталог | Профиль и скилл | Возможные проверки |',
    '|---|---|---|',
  ]
  for (const { path, found } of rows) {
    const checks = Object.values(found)
      .flat()
      .map((c) => '`' + c + '`')
      .join(' · ')
    lines.push(
      '| `' +
        path +
        '` | ' +
        Object.keys(found)
          .map((k) => '`hub-' + k + '`')
          .join(' ') +
        ' | ' +
        (checks || 'См. CI проекта') +
        ' |',
    )
  }
  if (!rows.length)
    lines.push(
      '',
      'Поддерживаемые манифесты не найдены. Доступны общие скиллы SpecOps, ревью и ADR.',
    )
  return { keys, map: lines.join('\n') + '\n' }
}

function stackSkill(key, rows) {
  const { title, advice, hint } = profiles[key]
  const body = advice ?? read(safePath(home, 'rules/stacks/' + key + '.md')).trim()
  const dirs = rows.filter((r) => r.found[key]).map((r) => '- `' + r.path + '`')
  return [
    '---',
    'name: hub-' + key,
    'description: ' +
      JSON.stringify(
        'Изменение или ревью кода в этом хабе (' +
          title +
          '). Применяй для затронутых модулей этого профиля.',
      ),
    '---',
    '',
    '# ' + title,
    '',
    body,
    '',
    hint,
    '',
    'Каталоги относительно хаба и команды в `.hub/projects.md`',
    '',
    ...dirs,
    '',
  ].join('\n')
}

// Keep the command and matcher stable when the set of projects changes.
const clients = {
  antigravity: { settings: '.agents/hooks.json', tools: tools.antigravity },
  kimi: { settings: '.hub/kimi/kimi.plugin.json', tools: tools.kimi },
  codex: {
    settings: '.codex/hooks.json',
    tools: ['apply_patch', 'Edit', 'Write'],
  },
  claude: {
    settings: '.claude/settings.json',
    entry: 'CLAUDE.md',
    instructions: '@AGENTS.md\n',
    tools: ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'],
  },
  gemini: {
    settings: '.gemini/settings.json',
    script: '"${GEMINI_PROJECT_DIR}/hub.mjs"',
    entry: 'GEMINI.md',
    instructions: '@./AGENTS.md\n',
    tools: ['write_file', 'replace'],
    editEvent: 'AfterTool',
    milliseconds: true,
  },
  qwen: {
    settings: '.qwen/settings.json',
    script: '"${QWEN_PROJECT_DIR}/hub.mjs"',
    entry: 'QWEN.md',
    instructions:
      'Перед работой прочитай [AGENTS.md](AGENTS.md). Общие скиллы хаба находятся в .agents/skills/.\n',
    tools: ['write_file', 'edit', 'notebook_edit'],
  },
}

function hookGroup(id, args, seconds = args.startsWith('start') ? 10 : 120, legacy = false) {
  const client = clients[id]
  let command
  if (!legacy) {
    // Resolve the client's directory inside Node. The command also runs in cmd and PowerShell.
    const base =
      id === 'codex'
        ? 'process.cwd()'
        : 'process.env.' + id.toUpperCase() + '_PROJECT_DIR || process.cwd()'
    const launch =
      'const root=' +
      base +
      ";if(require('node:fs').existsSync(root+'/.hub/config.json'))import(require('node:url').pathToFileURL(root+'/hub.mjs').href)"
    command = 'node -e "' + launch + '" hub.mjs hook ' + args
    if (id === 'gemini' || id === 'qwen') command += ' ' + id
  } else if (id === 'codex')
    command = 'if [ -f .hub/config.json ]; then node ./hub.mjs hook ' + args + '; fi'
  else if (id === 'claude') command = 'node "$CLAUDE_PROJECT_DIR/hub.mjs" hook ' + args
  else command = 'node ' + client.script + ' hook ' + args + ' ' + id
  const timeout = seconds * (client.milliseconds ? 1000 : 1)
  const group = { hooks: [{ type: 'command', command, timeout }] }
  if (args.startsWith('edit')) group.matcher = '^(' + client.tools.join('|') + ')$'
  return group
}

function mergeHooks(raw, id, before) {
  const config = JSON.parse(raw ?? '{}')
  let changed = false
  config.hooks ??= {}
  if (Array.isArray(config) || typeof config.hooks !== 'object' || Array.isArray(config.hooks))
    throw Error('Ожидался объект hooks')
  for (const [event, args] of [
    ['SessionStart', 'start'],
    [clients[id].editEvent ?? 'PostToolUse', 'edit'],
    [id === 'gemini' ? 'AfterAgent' : 'Stop', 'finish'],
  ]) {
    const groups = (config.hooks[event] ??= [])
    const group = hookGroup(id, args)
    if (!Array.isArray(groups)) throw Error('Ожидался массив ' + event)
    const matches = groups.filter((g) =>
      g.hooks?.some((h) => h.command === group.hooks[0].command),
    )
    if (matches.length > 1)
      throw Error('Повторяется хук ' + event + ' в ' + clients[id].settings)
    if (matches.length === 1) {
      const current = matches[0]
      if (isDeepStrictEqual(current, group)) continue
      if (args === 'finish' && isDeepStrictEqual(current,hookGroup(id,args,10))) {
        groups[groups.indexOf(current)] = group
        changed = true
        continue
      }
      // Qwen persists a per-command switch in the project settings.
      if (
        id === 'qwen' &&
        typeof current.hooks[0]?.enabled === 'boolean' &&
        isDeepStrictEqual(current, {
          ...group,
          hooks: [{ ...group.hooks[0], enabled: current.hooks[0].enabled }],
        })
      )
        continue
    }
    changed = true
    const legacy = [hookGroup(id, args, undefined, true)]
    if (args === 'edit' && ['codex', 'claude'].includes(id)) {
      for (const old of [true, false]) {
        legacy.push(hookGroup(id, args, 10, old))
        for (const timeout of [10, 120])
          legacy.push(hookGroup(id, [args, ...before].join(' '), timeout, old))
      }
    }
    const index = groups.findIndex((g) =>
      legacy.some((old) => {
        if (id === 'qwen' && typeof g.hooks?.[0]?.enabled === 'boolean')
          old.hooks[0].enabled = g.hooks[0].enabled
        return isDeepStrictEqual(g, old)
      }),
    )
    if (index !== -1) {
      if (id === 'qwen' && typeof groups[index].hooks[0].enabled === 'boolean')
        group.hooks[0].enabled = groups[index].hooks[0].enabled
      groups[index] = group
    } else {
      if (
        groups.some((g) =>
          g.hooks?.some(
            (h) => h.command?.includes('hub.mjs') && h.command.includes('hook ' + args),
          ),
        )
      )
        throw Error('Изменён хук ' + event + '. Сверь его с настройками хаба.')
      groups.push(group)
    }
  }
  return changed ? json(config) : raw
}

function plan(root, init, options, warnings) {
  for (const dir of ['openspec/changes', 'openspec/specs']) {
    const info = stat(safePath(root, dir))
    if (info && !info.isDirectory()) throw Error('Ожидался каталог ' + dir)
  }
  if (stat(root)?.isSymbolicLink()) throw Error('Каталог назначения является ссылкой')
  const changes = new Map()
  const get = (name) => {
    const file = safePath(root, name)
    return stat(file) ? read(file) : undefined
  }
  function set(name, content) {
    if (get(name) !== content) changes.set(name, content)
  }
  const configText = get(configFile)
  if (init && configText) throw Error('Хаб уже существует. Выполни sync из его каталога.')
  if (!init && !configText) throw Error('Не найден ' + configFile)
  const config =
    options.settings ??
    (init
      ? {
          projects: options.project ?? ['.'],
          depth: 3,
          claude: options.claude ?? true,
          gemini: options.gemini ?? true,
          qwen: options.qwen ?? true,
          antigravity: options.antigravity ?? true,
          kimi: options.kimi ?? true,
          autoSync: options['auto-sync'] ?? true,
          autoCheck: true,
          ...defaults,
        }
      : JSON.parse(configText))
  validateConfig(config)
  if (init) {
    config.projects = config.projects.map((project) => {
      const path = resolve(root, project)
      return portable(relative(root, stat(path) ? realpathSync(path) : path)) || '.'
    })
  }
  if (init || (options.settings && !isDeepStrictEqual(config, JSON.parse(configText))))
    set(configFile, json(config))
  if (typeof config.autoSync !== 'boolean' || typeof config.claude !== 'boolean')
    throw Error('Проверь autoSync и claude в ' + configFile)
  const rows =
    init && !stat(root) && config.projects.every((p) => p === '.')
      ? []
      : scan(root, config, warnings)
  const { keys, map } = inventory(rows)
  const enabled = config.codex === false ? [] : ['codex']
  for (const id of ['claude', 'gemini', 'qwen', 'antigravity', 'kimi']) {
    if (config[id]) enabled.push(id)
  }
  if (!enabled.length) throw Error('Выбери хотя бы одного клиента')
  const targets = config.claude ? ['.agents', '.claude'] : ['.agents']
  const base = [
    'hub.mjs',
    '.hub/profiles.mjs',
    '.hub/paths.mjs',
    '.hub/docker.mjs',
    '.hub/clients.mjs',
    ...(config.kimi ? ['.hub/kimi/run.mjs'] : []),
    '.hub/checks.mjs',
    '.hub/project-config.mjs',
    '.hub/migrations.mjs',
    '.hub/session.mjs',
    '.hub/evidence.mjs',
    '.hub/rehearse.mjs',
    '.hub/runner.mjs',
    '.hub/review.mjs',
    '.hub/wizard.mjs',
    '.hub/semgrep.mjs',
    '.hub/semgrep.yml',
    '.hub/OpenSpec-LICENSE',
    'SPECOPS.md',
    'WORKFLOW.md',
    'docs/change-checks.md',
    'rules/specops.md',
    'rules/review.md',
    'rules/build-plan-template.md',
    'openspec/config.yaml',
    'rules/backend-change-safety/SKILL.md',
    'rules/backend-change-safety/references/dbt.md',
    'rules/backend-change-safety/references/postgres-ddl.md',
    ...guides.map((key) => 'rules/stacks/' + key + '.md'),
  ]
  for (const target of targets) {
    for (const file of [
      'cloudflare-security-audit/LICENSE',
      'gstack-review/LICENSE',
      'gstack-review/checklist.md',
    ])
      base.push(target + '/skills/' + file)
    for (const skill of skills) base.push(target + '/skills/' + skill + '/SKILL.md')
    for (const [skill, refs] of Object.entries(security)) {
      for (const name of [
        'LICENSE.txt',
        'agents/openai.yaml',
        ...refs.map((ref) => 'references/' + ref + '.md'),
      ])
        base.push(target + '/skills/' + skill + '/' + name)
    }
    for (const ref of ['answers', 'project-config', 'where-things-stand'])
      base.push(target + '/skills/openspec/references/' + ref + '.md')
  }
  const marker = '.agents/skills/.openspec-target'
  if (get(marker) === undefined)
    set(marker, config.claude ? 'claude own-files\ncodex\n' : 'codex\n')
  if (config.claude)
    for (const command of commands) base.push('.claude/commands/opsx/' + command + '.md')
  for (const name of base) {
    const old = get(name)
    if (!init && old === undefined) throw Error('Отсутствует ' + name)
    if (!init) continue
    if (
      name === 'openspec/config.yaml' &&
      (old !== undefined || get('openspec/config.yml') !== undefined)
    ) {
      if (!old) throw Error('Уже есть openspec/config.yml. Сначала согласуй конфигурацию.')
      continue
    }
    const content = read(join(home, name))
    if (old !== undefined && old !== content) throw Error('Конфликт ' + name)
    set(name, content)
  }
  // Only the distribution README has the template footer. Never propagate a project's own README.
  if (init) {
    const source = join(home, 'README.md')
    const guide = stat(source)?.isFile() ? read(source) : ''
    const footer = guide.indexOf('<!-- dev-hub-template-only -->')
    const name = stat(join(root, 'README.md')) ? 'DEV-HUB.md' : 'README.md'
    if (footer > 0 && !stat(join(root, name)))
      set(name, guide.slice(0, footer).trimEnd() + '\n')
  }
  const agents = get('AGENTS.md')
  if (init && agents === undefined) set('AGENTS.md', read(join(home, 'AGENTS.md')))
  else if (init && !agents.includes('<!-- dev-hub -->'))
    set(
      'AGENTS.md',
      agents +
        '\n\n<!-- dev-hub -->\nДля изменений прочитай [SpecOps](SPECOPS.md) и [карту проектов](.hub/projects.md). Перед работой сверь `node hub.mjs check`. ' +
        securityGuide +
        '\n',
    )
  else if (!init && agents === undefined) throw Error('Отсутствует AGENTS.md')
  for (const id of enabled) {
    const { entry, instructions } = clients[id]
    if (entry && get(entry) === undefined) set(entry, instructions)
  }

  const oldState = get(stateFile)
  if (init && oldState) throw Error('Уже есть ' + stateFile)
  const previous = JSON.parse(oldState ?? '{"keys":[],"files":{}}')
  if (previous.codex !== undefined && previous.codex !== (config.codex !== false))
    throw Error('Состав клиентов выбирается при создании хаба')
  if (previous.claude !== undefined && previous.claude !== config.claude)
    throw Error('Режим Claude выбирается при init. Верни исходное значение claude.')
  for (const id of ['gemini', 'qwen', 'antigravity', 'kimi'])
    if (previous[id] && !config[id])
      throw Error('Верни ' + id + ' в ' + configFile + ' или отключи хуки в самом клиенте.')
  if (!previous.keys.every((k) => Object.hasOwn(profiles, k)))
    throw Error('Неизвестный профиль в ' + stateFile)
  const generated = { [mapFile]: map }
  for (const target of targets)
    for (const key of keys)
      generated[target + '/skills/hub-' + key + '/SKILL.md'] = stackSkill(key, rows)
  const files = {}
  for (const name of new Set([...Object.keys(previous.files), ...Object.keys(generated)])) {
    if (name !== mapFile && !/^\.(agents|claude)\/skills\/hub-[a-z]+\/SKILL\.md$/.test(name))
      throw Error('Недопустимый путь в ' + stateFile)
    const old = get(name)
    const content = generated[name]
    if (old !== undefined && old !== content && previous.files[name] !== digest(old))
      throw Error(
        'Локальные изменения в ' +
          name +
          '. Перенеси их в отдельный скилл или правила перед sync.',
      )
    if (content !== undefined) files[name] = digest(content)
    set(name, content)
  }
  for (const id of enabled) {
    const { settings } = clients[id]
    const raw = get(settings)
    if (id === 'antigravity') set(settings, antigravityConfig(raw))
    else if (id === 'kimi') set(settings, kimiConfig(raw, digest(root)))
    else set(settings, mergeHooks(raw, id, previous.keys))
  }
  const scopes = rows.map(({ path, found }) => ({ path, keys: Object.keys(found) }))
  const graph = dependencyGraph(root, scopes)
  if (graph.edges.length || graph.unresolved.length)
    set(
      mapFile,
      map +
        '\n## Local dependencies\n\n' +
        graph.edges
          .map(
            (e) => '- `' + e.consumer + '` consumes `' + e.provider + '` (' + e.source + ')',
          )
          .join('\n') +
        '\nUnresolved relationships: ' +
        graph.unresolved.length +
        '\n',
    )
  set(
    stateFile,
    json({
      keys,
      files,
      scopes,
      graph,
      codex: config.codex !== false,
      claude: config.claude,
      gemini: config.gemini,
      qwen: config.qwen,
      antigravity: config.antigravity,
      kimi: config.kimi,
    }),
  )
  return { changes, keys, autoSync: config.autoSync }
}

function apply(root, changes) {
  for (const [name, content] of changes) {
    const file = safePath(root, name)
    if (content === undefined) {
      unlinkSync(file)
      continue
    }
    mkdirSync(dirname(file), { recursive: true })
    const temp = file + '.tmp-' + process.pid
    writeFileSync(temp, content, { flag: 'wx', mode: stat(file)?.mode ?? 0o644 })
    renameSync(temp, file)
  }
  for (const name of ['openspec/changes', 'openspec/specs'])
    mkdirSync(safePath(root, name), { recursive: true })
}

function audit(root) {
  const issues = []
  function walk(dir) {
    if (!stat(dir)?.isDirectory()) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      if (!entry.isFile()) continue
      if (entry.name === 'tasks.md' && /^\s*[-*] \[ \]/m.test(read(path)))
        issues.push(relative(root, path) + ' — незакрытые задачи в архиве')
      if (entry.name === 'spec.md' && /^## Purpose\s+TBD/im.test(read(path)))
        issues.push(relative(root, path) + ' — заполни Purpose')
    }
  }
  walk(safePath(root, 'openspec/changes/archive'))
  walk(safePath(root, 'openspec/specs'))
  return issues
}

function changedFiles(input) {
  const files = new Map()
  const path = input.file_path ?? input.notebook_path ?? input.path
  if (typeof path === 'string') {
    const content =
      input.new_string ??
      input.new_source ??
      input.content ??
      input.edits?.map((edit) => edit.new_string).join('\n') ??
      ''
    files.set(path, String(content).slice(0, 65536))
    return files
  }
  let current
  for (const line of String(input.command ?? input.patch ?? input.input ?? '').split(
    /\r?\n/,
  )) {
    const header = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to):\s*(.+)$/.exec(line)
    if (header) {
      current = header[1]
      files.set(current, '')
    } else if (current && line.startsWith('+') && files.get(current).length < 65536) {
      files.set(current, files.get(current) + line.slice(1, 65537) + '\n')
    }
  }
  return files
}

async function hook([action, ...files]) {
  const client =
    action !== 'verify' && ['gemini', 'qwen', 'antigravity', 'kimi'].includes(files[0])
      ? files[0]
      : undefined
  const raw = action === 'verify' ? {} : JSON.parse(read(0) || '{}')
  const event = normalizeEvent(client, raw)
  if (client && event.session_id) event.session_id = client + ':' + event.session_id
  const unlock = lockSession(home,event)
  try {
  if (action === 'finish') {
    if (client === 'antigravity' && raw.fullyIdle === false && !event.stop_hook_active) {
      console.log(json({ decision: 'stop' }))
      return
    }
    const config = JSON.parse(read(safePath(home, configFile)))
    validateConfig(config)
    const scopes = JSON.parse(read(safePath(home, stateFile))).scopes
    const state = sessionState(home, event)
    let finalReport
    if (config.autoCheck !== false && state?.data && !event.stop_hook_active) {
      const { snapshot, warnings } = changeSnapshot(home, config, scopes, undefined, state.data.baseline)
      const changed = sessionChanges(state.data.baseline, snapshot)
      const pending = changed.filter((f) => state.data.checked[f] !== snapshot[f])
      if (pending.length) {
        const byDirectory = new Map(scopes.map((s) => [resolve(home, s.path), s.keys]))
        const checks = await checkFiles(home, changed, byDirectory, config)
        checks.lines.push(...warnings)
        checks.incomplete ||= warnings.length > 0
        state.data.checks = checks
        for (const f of changed) state.data.checked[f] = snapshot[f]
        delete state.data.reviewEvidence
        queueReview(home, event, config, pending)
      }
      if (warnings.length || state.data.warnings.length) {
        state.data.checks ??= {lines:[],failed:false,incomplete:true}
        state.data.checks.incomplete = true
        state.data.checks.lines.push(...warnings,...state.data.warnings)
      }
      if (changed.length) {
        const risk = assessRisk(
          changed.map((f) => portable(relative(home, f))),
          config.criticalPaths,
        )
        const expected = ['cloudflare', 'gstack'].filter((k) => config.reviews?.[k] !== false)
        const report = readiness(
          state.data.checks ?? { lines: [], incomplete: true },
          risk,
          state.data.reviewEvidence ?? combineReviews([], expected),
        )
        state.data.version = digest(
          JSON.stringify(changed.sort().map((f) => [f, snapshot[f]])),
        )
        report.version = state.data.version
        state.data.report = report
        finalReport = JSON.stringify(report)
      }
      saveSession(state, state.data)
    }
    if (finalReport) console.error('Dev Hub readiness: ' + finalReport)
    console.log(
      json(
        stopOutput(
          client,
          finishReview(
            home,
            event,
            config,
            client === 'gemini' || event.hook_event_name === 'AfterAgent',
          ),
        ),
      ),
    )
    return
  }
  if (action === 'start') {
    const warnings = []
    const { keys: active, changes, autoSync } = plan(home, false, {}, warnings)
    let notice = ''
    if (changes.size) {
      if (autoSync) {
        apply(home, changes)
        notice =
          'Хаб обновлён автоматически. Прочитай нужные .agents/skills/hub-*/SKILL.md с диска в этой сессии.'
      } else
        notice = 'Манифесты или настройки изменились. Проверь node hub.mjs sync --dry-run.'
    }
    const startConfig = JSON.parse(read(safePath(home, configFile)))
    if (startConfig.autoCheck !== false)
      beginSession(
        home,
        event,
        startConfig,
        JSON.parse(read(safePath(home, stateFile))).scopes,
      )
    const context = [
      'Прочитай AGENTS.md в корне хаба. SpecOps в SPECOPS.md. Карта в .hub/projects.md. До решения и после правок применяй backend-change-safety для сервера и frontend-change-safety для UI.',
      securityGuide,
      'Для поиска функциональных регрессий и ревью реализации используй hub-find-bugs.',
      'Предпочитай встроенные инструменты записи. При включённом autoCheck и разрешении на ручные проверки сам повтори node hub.mjs verify для путей, которые записал через shell. В итоге разделяй OK, FAIL и SKIP.',
      'Прочитай с диска скиллы затронутых профилей по пути .agents/skills/hub-<профиль>/SKILL.md.',
      ...active.map((k) => 'hub-' + k),
      notice,
    ]
    const warning = warnings.length
      ? warnings.join(' · ') + '. Данные этих манифестов пропущены до следующей сессии.'
      : ''
    console.log(
      json(
        startOutput(client, [context.join(' ').trim(), warning].filter(Boolean).join('\n'), {
          ...(warnings.length && {
            systemMessage: warning,
          }),
          hookSpecificOutput: {
            hookEventName: 'SessionStart',
            ...(!client &&
              process.env.CLAUDE_PROJECT_DIR &&
              autoSync &&
              changes.size > 0 && { reloadSkills: true }),
            additionalContext: context.join(' ').trim(),
          },
        }),
      ),
    )
    return
  }
  const verify = action === 'verify'
  if (!verify && action !== 'edit') throw Error('Ожидался hook start или hook edit')
  const { tool_name: tool, tool_input: input = {} } = event
  if (
    event.tool_response?.success === false ||
    event.tool_response?.is_error ||
    event.tool_response?.error ||
    event.tool_response?.isError
  )
    return
  if (verify && !files.length) throw Error('Укажи пути файлов после verify')
  const editEvent = client
    ? (clients[client].editEvent ?? 'PostToolUse')
    : event.hook_event_name === 'AfterTool'
      ? 'AfterTool'
      : 'PostToolUse'
  if (!verify) {
    if (client && (!tool || !clients[client].tools.includes(tool))) return
    if (event.hook_event_name && event.hook_event_name !== editEvent) return
    if (tool && !Object.values(clients).some((c) => c.tools.includes(tool))) return
  }
  const edits = verify
    ? new Map(files.map((f) => [f, '']))
    : changedFiles(typeof input === 'string' ? { patch: input } : input)
  const paths = [...edits.keys()]
  if (!paths.length) return
  const config = JSON.parse(read(safePath(home, configFile)))
  validateConfig(config)
  const { scopes } = JSON.parse(read(safePath(home, stateFile)))
  const byDirectory = new Map(scopes.map(({ path, keys }) => [resolve(home, path), keys]))
  const relevant = new Set()
  const edited = []
  const working = verify ? process.cwd() : (event.cwd ?? home)
  for (const path of paths) {
    const original = resolve(working, path)
    // macOS exposes the same temporary directory via /var and /private/var.
    const file =
      process.platform === 'darwin' && original.startsWith('/var/')
        ? '/private' + original
        : original
    edited.push(file)
    let dir = dirname(file)
    while (!byDirectory.has(dir) && dir !== dirname(dir)) dir = dirname(dir)
    for (const hint of editHints(
      portable(relative(dir, file)),
      byDirectory.get(dir) ?? [],
      edits.get(path),
    ))
      relevant.add(hint)
  }
  const pending = verify ? null : queueReview(home, event, config, edited)
  const result =
    verify || config.autoCheck === undefined || config.autoCheck === true
      ? await checkFiles(home, edited, byDirectory, config)
      : {
          lines: ['SKIP · автоматические проверки отключены в .hub/config.json'],
          incomplete: true,
        }
  if (verify) {
    console.log(result.lines.join('\n'))
    if (result.failed || result.incomplete) process.exitCode = 1
    return
  }
  const notes = pending ? [pending] : []
  if (paths.some((p) => isManifest(basename(p))))
    notes.push(
      'Изменился манифест. При включённом autoSync карта обновится при следующем старте сессии.',
    )
  if (paths.some((p) => /(?:^|\/)openspec\/changes\//.test(portable(p))))
    notes.push('Перед завершением спецификации проверь openspec validate <id> --strict.')
  notes.push(...relevant, securityGuide, ...result.lines)
  if (result.failed || result.incomplete)
    notes.push(
      'Разбери FAIL и SKIP. Исправь ошибки в рамках задачи и повтори проверки. Укажи непроверенное в итоге.',
    )
  if (notes.length)
    console.log(
      json(
        editOutput(client, raw, notes.join('\n'), {
          ...(result.failed && {
            systemMessage:
              'Хаб обнаружил ошибки. ' +
              result.lines
                .filter((s) => s.includes(' · FAIL · '))
                .slice(0, 5)
                .join(' | '),
          }),
          hookSpecificOutput: {
            hookEventName: editEvent,
            additionalContext: notes.join('\n'),
          },
        }),
      ),
    )
  } finally {unlock()}
}

function main() {
  const [cmd, ...args] = process.argv.slice(2)
  if (cmd === 'rehearse') {
    if (args.length !== 1) throw Error('Use node hub.mjs rehearse <plan.json>')
    const file = resolve(args[0])
    const result = rehearse(dirname(file), JSON.parse(read(file)))
    console.log(json(result))
    if (result.some((r) => r.status !== 'OK')) process.exitCode = 1
    return
  }
  if (cmd === 'report' || cmd === 'review-result') {
    const unlock=lockSession(home,{session_id:args[0]})
    try {
    if (args.length !== 1) throw Error('Provide the session ID')
    const state = sessionState(home, { session_id: args[0] })
    if (!state?.data) throw Error('No active session snapshot')
    const activeConfig = JSON.parse(read(safePath(home,configFile)))
    const expected = ['cloudflare','gstack'].filter(k => activeConfig.reviews?.[k] !== false)
    if (cmd === 'review-result') {
      const input = JSON.parse(read(0))
      if (!state.data.version || input.version !== state.data.version)
        throw Error('Review version must match the current readiness report')
      state.data.reviewEvidence = combineReviews(input.reviews,expected)
      saveSession(state, state.data)
    }
    const config = JSON.parse(read(safePath(home, configFile)))
    const scopes = JSON.parse(read(safePath(home, stateFile))).scopes
    const { snapshot, warnings } = changeSnapshot(home, config, scopes, undefined, state.data.baseline)
    const changed = sessionChanges(state.data.baseline, snapshot)
    const version = digest(JSON.stringify(changed.sort().map((f) => [f, snapshot[f]])))
    if (version !== state.data.version || warnings.length || state.data.warnings.length) {
      console.log(json({ ready: false, status: 'Changes need a fresh final check' }))
      process.exitCode = 1
      return
    }
    const risk = assessRisk(
      changed.map((f) => portable(relative(home, f))),
      config.criticalPaths,
    )
    const report = readiness(
      state.data.checks ?? { lines: [], incomplete: true },
      risk,
      state.data.reviewEvidence ?? combineReviews([],expected),
    )
    console.log(json({ ...report, version }))
    return
    } finally {unlock()}
  }
  if (cmd === 'wizard')
    return wizard(args, {
      load(dir) {
        const root = targetPath(resolve(dir))
        const file = safePath(root, configFile)
        return { root, existing: stat(file) ? JSON.parse(read(file)) : null }
      },
      preview: (root, init, settings) => plan(root, init, { settings }),
      save: apply,
    })
  if (cmd === 'verify') return hook(['verify', ...args])
  if (cmd === 'hook') return hook(args)
  if (!cmd || cmd === '--help') {
    console.log(
      'node hub.mjs wizard [dir] [--dry-run] [--json [--apply]]\nnode hub.mjs init <dir> [--project ../api --project ../web] [--no-claude] [--no-gemini] [--no-qwen] [--no-antigravity] [--no-kimi] [--no-auto-sync] [--dry-run]\nnode hub.mjs scan [dir]\nnode hub.mjs sync [--dry-run]\nnode hub.mjs check\nnode hub.mjs verify <file...>',
    )
    return
  }
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    allowNegative: true,
    options: {
      'dry-run': { type: 'boolean' },
      'auto-sync': { type: 'boolean' },
      claude: { type: 'boolean' },
      gemini: { type: 'boolean' },
      qwen: { type: 'boolean' },
      antigravity: { type: 'boolean' },
      kimi: { type: 'boolean' },
      project: { type: 'string', multiple: true },
    },
  })
  if (cmd === 'scan') {
    if (positionals.length > 1 || Object.keys(values).length)
      throw Error('Используй node hub.mjs scan [dir]')
    console.log(inventory(scan(resolve(positionals[0] ?? '.'), { projects: ['.'] })).map)
    return
  }
  const init = cmd === 'init'
  if (
    init
      ? positionals.length !== 1
      : !['sync', 'check'].includes(cmd) ||
        positionals.length ||
        values.claude !== undefined ||
        values.gemini !== undefined ||
        values.qwen !== undefined ||
        values.antigravity !== undefined ||
        values.kimi !== undefined ||
        values['auto-sync'] !== undefined ||
        values.project
  )
    throw Error('Проверь аргументы. Справка — node hub.mjs --help')
  const root = init ? targetPath(resolve(positionals[0])) : home
  if (init && root === home) throw Error('Для обновления используй sync')
  const { changes } = plan(root, init, values)
  const issues = cmd === 'check' ? audit(root) : []
  for (const [name, data] of changes)
    console.log((data === undefined ? '- ' : stat(join(root, name)) ? '~ ' : '+ ') + name)
  for (const issue of issues) console.error(issue)
  if (cmd === 'check') {
    if (changes.size || issues.length) process.exitCode = 1
    else console.log('OK — карта, скиллы, хуки и локальный архив')
  } else if (!values['dry-run']) {
    apply(root, changes)
    console.log('Записано изменений: ' + changes.size)
  }
}

try {
  await main()
} catch (error) {
  if (process.argv[2] === 'hook')
    console.log(
      json({
        systemMessage:
          'Хаб не завершил обработку события. Проверки не подтверждены. Агенту нужно выполнить node hub.mjs check и сверить настройки.',
      }),
    )
  else {
    console.error(
      error instanceof SyntaxError
        ? 'Некорректный JSON. Проверь манифесты и настройки.'
        : error.message,
    )
    process.exitCode = 2
  }
}
