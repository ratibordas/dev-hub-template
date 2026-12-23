import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { semgrepBin } from './semgrep.mjs'
import { binary } from './runner.mjs'

const agents = ['codex', 'claude', 'gemini', 'qwen', 'antigravity', 'kimi']
const sections = {
  checks: ['lint', 'types', 'tests', 'gitleaks', 'semgrep'],
  reviews: ['cloudflare', 'gstack'],
}
export const defaults = Object.fromEntries(
  Object.entries(sections).map(([name, items]) => [name, flags(items, items)]),
)
function flags(all, chosen) {
  return Object.fromEntries(all.map((item) => [item, chosen.includes(item)]))
}
function active(all, settings) {
  return all.filter((name) => settings?.[name] !== false)
}
function list(v) {
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}
function selection(items, all, name, required = false) {
  if (
    !Array.isArray(items) ||
    items.some((s) => !all.includes(s)) ||
    (required && !items.length)
  )
    throw Error('Проверь ' + name + '. Допустимы ' + all.join(', '))
  return items
}
function validateKeys(obj, allowed) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj))
    throw Error('Ожидался объект настроек')
  for (const name of Object.keys(obj))
    if (!allowed.includes(name)) throw Error('Неизвестное поле ' + name)
}
export function validateConfig(config) {
  if (
    config.criticalPaths !== undefined &&
    (!Array.isArray(config.criticalPaths) ||
      config.criticalPaths.some(
        (p) => typeof p !== 'string' || !/^[\w./-]+$/.test(p) || p.includes('..'),
      ))
  )
    throw Error('criticalPaths must be relative path prefixes')
  if (config.typeProjects !== undefined) {
    validateKeys(config.typeProjects, Object.keys(config.typeProjects))
    for (const [key, value] of Object.entries(config.typeProjects))
      if (
        !/^[\w./-]+$/.test(key) ||
        key.includes('..') ||
        typeof value !== 'string' ||
        !/^[\w./-]+\.json$/.test(value) ||
        value.startsWith('/') ||
        value.includes('..')
      )
        throw Error('typeProjects must map local module paths to local JSON files')
  }
  for (const [section, all] of Object.entries(sections)) {
    if (config[section] === undefined) continue
    validateKeys(config[section], all)
    for (const value of Object.values(config[section]))
      if (typeof value !== 'boolean') throw Error('Ожидалось true или false в ' + section)
  }
  for (const k of ['autoSync', 'autoCheck', ...agents]) {
    if (config[k] !== undefined && typeof config[k] !== 'boolean') throw Error('Проверь ' + k)
  }
}

function configure(existing, answers) {
  validateKeys(answers, [
    'projects',
    'depth',
    'autoCheck',
    'autoSync',
    'agents',
    'checks',
    'reviews',
    'criticalPaths',
    'typeProjects',
  ])
  const base = existing ?? {
    projects: ['.'],
    depth: 3,
    autoSync: true,
    autoCheck: true,
    ...flags(agents, agents),
  }
  const result = { ...base }
  if (answers.agents !== undefined) {
    const chosen = selection(answers.agents, agents, 'agents', true)
    if (existing)
      throw Error(
        'Выбор клиентов доступен при создании хаба. Для нового набора укажи другой каталог.',
      )
    Object.assign(result, flags(agents, chosen))
  }
  for (const key of [
    'projects',
    'depth',
    'autoCheck',
    'autoSync',
    'criticalPaths',
    'typeProjects',
  ])
    if (answers[key] !== undefined) result[key] = answers[key]
  for (const [key, all] of Object.entries(sections)) {
    result[key] =
      answers[key] === undefined
        ? { ...defaults[key], ...base[key] }
        : flags(all, selection(answers[key], all, key))
  }
  if (
    !Array.isArray(result.projects) ||
    !result.projects.length ||
    result.projects.some((p) => typeof p !== 'string' || !p.trim() || /[\x00-\x1f]/.test(p))
  )
    throw Error('Укажи список каталогов projects')
  if (!Number.isInteger(result.depth) || result.depth < 0 || result.depth > 6)
    throw Error('Допустимая глубина 0–6')
  validateConfig(result)
  return result
}

export async function wizard(args, { load, preview, save }) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      apply: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
    },
  })
  if (positionals.length > 1 || (values.apply && (!values.json || values['dry-run'])))
    throw Error('Используй wizard [папка] [--dry-run] или wizard [папка] --json [--apply]')
  const rl = values.json
    ? null
    : createInterface({ input: process.stdin, output: process.stdout, crlfDelay: Infinity })
  const lines = rl?.[Symbol.asyncIterator]()
  const cancel = Symbol('cancel')
  async function ask(title, fallback, parse = (v) => v) {
    for (;;) {
      process.stdout.write(title + ' [' + fallback + '] > ')
      const { value, done } = await lines.next()
      if (done || /^(q|отмена)$/i.test(value.trim())) throw cancel
      try {
        return parse(value.trim() || String(fallback))
      } catch (error) {
        console.log(error.message)
      }
    }
  }
  const yes = (v) => {
    if (/^(y|yes|д|да)$/i.test(v)) return true
    if (/^(n|no|н|нет)$/i.test(v)) return false
    throw Error('Ответь да или нет')
  }
  const choose = (title, all, chosen, required = false) =>
    ask(title + ' (' + all.join(', ') + ')', chosen.join(',') || '-', (s) =>
      selection(s === '-' ? [] : list(s), all, title, required),
    )
  try {
    if (rl)
      console.log(
        'Dev Hub · Enter сохраняет предложенный вариант, q отменяет. Списки через запятую, «-» выключает весь список проверок. OpenSpec, AGENTS.md и базовые скиллы остаются.',
      )
    const dest =
      positionals[0] ??
      (rl ? await ask('Куда установить хаб или какую папку настроить?', '.') : '.')
    const { root, existing } = load(dest)
    const base = configure(existing, {})
    let answers = {}
    if (values.json) answers = JSON.parse(readFileSync(0, 'utf8'))
    else {
      if (existing) console.log('Существующий хаб. Сохраняю подключённые клиенты.')
      else answers.agents = await choose('Клиенты', agents, agents, true)
      console.log(
        'Точка означает сам хаб. Для соседних проектов введи, например, ../api, ../web.',
      )
      answers.projects = await ask(
        'Папки проектов относительно хаба',
        base.projects.join(','),
        (v) => {
          const paths = list(v)
          if (!paths.length) throw Error('Укажи хотя бы один каталог')
          return paths
        },
      )
      answers.depth = await ask('Глубина поиска от 0 до 6', base.depth, (s) => {
        if (!/^[0-6]$/.test(s)) throw Error('Нужна цифра от 0 до 6')
        return Number(s)
      })
      answers.autoSync = await ask(
        'Обновлять карту при старте?',
        base.autoSync ? 'да' : 'нет',
        yes,
      )
      answers.criticalPaths = await ask(
        'Critical path prefixes (comma-separated, - for none)',
        base.criticalPaths?.join(',') || '-',
        (v) => (v === '-' ? [] : list(v)),
      )
      answers.typeProjects = await ask(
        'TypeScript project overrides as JSON',
        JSON.stringify(base.typeProjects ?? {}),
        JSON.parse,
      )
      answers.autoCheck = await ask(
        'Автопроверки и ревью при изменениях?',
        base.autoCheck === false ? 'нет' : 'да',
        yes,
      )
      if (answers.autoCheck) {
        console.log(
          'lint — линтеры, types — типы, tests — тесты, gitleaks — секреты, semgrep — локальные правила.',
        )
        answers.checks = await choose(
          'Локальные проверки',
          sections.checks,
          active(sections.checks, base.checks),
        )
        console.log(
          'cloudflare — защитные меры в режиме guidance, gstack — регрессии. Вместе занимают до одного продолжения ответа.',
        )
        answers.reviews = await choose(
          'Ревью текущим агентом в конце хода',
          sections.reviews,
          active(sections.reviews, base.reviews),
        )
      }
    }
    const config = configure(existing, answers)
    const plan = preview(root, !existing, config)
    const report = {
      root,
      openspec: true,
      agents: agents.filter((k) => (k === 'codex' ? config[k] !== false : config[k])),
      config,
      profiles: plan.keys,
      setup: [
        ...(config.antigravity
          ? ['Antigravity · открой корень хаба и проверь доверие к .agents/hooks.json.']
          : []),
        ...(config.kimi
          ? [
              'Kimi Code CLI 2.x · один раз из корня хаба выполни в чате /plugins install ./.hub/kimi и открой новую сессию.',
            ]
          : []),
      ],
      changes: [...plan.changes].map(([p, data]) => (data === undefined ? '- ' + p : p)),
      tools: { gitleaks: !!binary('gitleaks'), semgrep: !!semgrepBin() },
    }
    if (rl) {
      console.log('\n' + root + ' · ' + (existing ? 'настройка' : 'создание'))
      console.log(
        'OpenSpec 2.4.1 · ' +
          report.agents.join(', ') +
          ' · профили ' +
          (plan.keys.join(', ') || 'пока нет'),
      )
      console.log(
        'Проекты ' +
          config.projects.join(', ') +
          ' · глубина ' +
          config.depth +
          ' · autoSync ' +
          config.autoSync +
          ' · autoCheck ' +
          config.autoCheck,
      )
      if (config.autoCheck) {
        console.log(
          'Проверки ' +
            (active(sections.checks, config.checks).join(', ') || 'нет') +
            ' · ревью ' +
            (active(sections.reviews, config.reviews).join(', ') || 'нет'),
        )
        for (const [tool, found] of Object.entries(report.tools))
          if (!found && config.checks[tool]) console.log('SKIP · ' + tool + ' не найден')
      }
      for (const instruction of report.setup) console.log(instruction)
      const visible = report.changes.filter(
        (p) =>
          p.startsWith('- ') ||
          /settings\.json|hooks\.json|kimi\.plugin\.json|config\.json|AGENTS\.md/.test(p),
      )
      console.log('Файлов к изменению — ' + report.changes.length)
      if (visible.length) console.log('Настройки и удаления · ' + visible.join(', '))
    }
    const commit = values.json
      ? values.apply
      : !values['dry-run'] && (await ask('Записать изменения?', 'нет', yes))
    if (commit) {
      const current = load(dest)
      if (
        current.root !== root ||
        !isDeepStrictEqual(current.existing, existing) ||
        !isDeepStrictEqual(preview(root, !existing, config).changes, plan.changes)
      )
        throw Error('Содержимое хаба изменилось во время настройки. Повтори просмотр.')
      save(root, plan.changes)
    }
    console.log(
      rl
        ? commit
          ? 'Сохранено. Открой корень хаба в новой сессии.'
          : 'Без записи.'
        : JSON.stringify({ ...report, applied: !!commit }, null, 2),
    )
  } catch (e) {
    if (e === cancel) console.log('Отменено. Без записи.')
    else throw e
  } finally {
    rl?.close()
  }
}
