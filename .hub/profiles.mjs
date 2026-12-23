import { portable } from './paths.mjs'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve, relative } from 'node:path'

const pythonFile = /\.(py|pyi)$/
const jsFile = /\.(?:[mc]?[jt]sx?|vue|svelte)$|(?:^|\/)package\.json$/
const components = /\.[mc]?[jt]sx?$/

export const profiles = {
  python: {
    title: 'Python',
    match: pythonFile,
    hint: 'Проверь тест изменённого модуля и обработку исключений в окружении проекта.',
  },
  django: {
    title: 'Django ORM, HTTP и миграции',
    match: pythonFile,
    hint: 'Проверь права на маршруте и assertNumQueries на полной странице.',
  },
  fastapi: {
    title: 'FastAPI и Pydantic',
    match: pythonFile,
    hint: 'Сверь response_model, OpenAPI, валидацию, зависимости и отмену запроса.',
  },
  node: {
    title: 'Node.js и пакеты JavaScript',
    match: jsFile,
    hint: 'Сверь scripts пакета, обработку отказов и блокирующие операции в event loop.',
  },
  typescript: {
    title: 'TypeScript и границы типов',
    match: /\.[cm]?tsx?$|(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/,
    hint: 'Проверь typecheck пакета, потребителей типов и валидацию входных данных.',
  },
  react: {
    title: 'React и жизненный цикл компонентов',
    match: components,
    hint: 'Проверь повторное монтирование, очистку эффекта и запоздалый ответ.',
  },
  nextjs: {
    title: 'Next.js, App Router и Pages Router',
    match: components,
    hint: 'Сверь границу Server/Client, гидратацию и инвалидацию кэша после записи.',
  },
  frontend: {
    title: 'веб-интерфейс',
    match: /\.(?:[mc]?[jt]sx?|vue|svelte|css|scss|html)$/,
    advice:
      'До проектирования и перед сдачей примени frontend-change-safety. Проверь компоненты дизайн-системы, фокус, ошибки и восстановление состояния.',
    hint: 'frontend-change-safety — Microsoft Edge, клавиатура, узкий экран и ошибка запроса.',
  },
  backend: {
    title: 'серверный API',
    match: /\.(?:py|go|[cm]?[jt]s|sql|proto|rs|java|kt)$/,
    advice:
      'До выбора решения и после последних правок примени персональный backend-change-safety. Переносимая версия лежит в rules/backend-change-safety/SKILL.md. Сверь существующий API, запросы и нагрузку, миграции, транзакции и блокировки.',
    hint: 'backend-change-safety — контракт, права, нагрузка, миграции и блокировки.',
  },
  go: {
    title: 'Go',
    match: /\.go$|(?:^|\/)go\.(mod|sum|work)$/,
    hint: 'Проверь gofmt, go test и при конкуренции -race, отмену контекста и завершение горутин.',
  },
  rust: {
    title: 'Rust',
    match: /\.rs$|(?:^|\/)Cargo\.(toml|lock)$/,
    advice:
      'Найди пакет workspace, активные feature flags и минимальную версию Rust. Проверь границы владения, ошибки и отсутствие panic на внешних данных.',
    hint: 'Проверь cargo fmt --check и тесты затронутого пакета с нужными features.',
  },
  docker: {
    title: 'Docker и Compose',
    match: /(?:^|\/)(?:Dockerfile[^/]*|(?:docker-)?compose[^/]*\.ya?ml)$/,
    advice:
      'Сверь контекст сборки, .dockerignore, пользователя контейнера, порты, тома и healthcheck. Убедись, что секреты не попадают в слои. Учитывай зависимости сервисов при старте.',
    hint: 'Проверь конфигурацию без вывода значений окружения. Удаление томов требует отдельного разрешения.',
  },
  terraform: {
    title: 'Terraform',
    match: /\.tf(?:vars|\.json)?$/,
    advice:
      'Определи модуль, потребителей outputs и используемый state. Отметь замены ресурсов, изменения доступа и необратимые операции. Обсуди перенос адресов до переименования.',
    hint: 'Проверь формат и валидацию в подготовленном каталоге. Не запускай apply или изменение state автоматически.',
  },
  helm: {
    title: 'Helm',
    match: /\.(?:ya?ml|tpl)$/,
    advice:
      'Проследи значения от values до шаблона. Проверь селекторы, probes, лимиты, service account и совместимость с текущим релизом. При рендере используй фиктивные секреты.',
    hint: 'Проверь helm lint и рендер затронутого chart локально, без обращения к кластеру.',
  },
  dbt: {
    title: 'dbt',
    match: /\.(?:sql|ya?ml)$/,
    advice:
      'Проверь зависимости ref и source, ключи, гранулярность, NULL и повторный инкремент. Сравни полную и инкрементальную выборки на синтетическом примере.',
    hint: 'Сверь dbt parse и тесты модели на изолированном target. Не запускай full-refresh в общем окружении.',
  },
}

const signals = {
  python: [
    /\bexcept\s*(?:BaseException|Exception)?\s*:/,
    'Проверь слишком широкий перехват исключений, отмену операции и условия повторной попытки.',
  ],
  django: [
    /\b(select_for_update|transaction\.atomic)\s*\(/,
    'Проверь длительность транзакции и конфликт двух соединений в TransactionTestCase.',
  ],
  fastapi: [
    /\b(time\.sleep|requests\.[a-z]+)\s*\(/,
    'Проверь блокирующий вызов внутри async def, таймаут и отмену зависимостей.',
  ],
  typescript: [
    /\bas\s+any\b|@ts-(?:ignore|nocheck)/,
    'Проверь обход типизации. Добавь сужение типа или проверку внешнего значения во время исполнения.',
  ],
  node: [
    /\b(?:execFileSync|execSync|readFileSync|writeFileSync|spawnSync)\s*\(/,
    'Оцени синхронную операцию на пути запроса и задержку event loop.',
  ],
  go: [
    /\bcontext\.(?:Background|TODO)\s*\(/,
    'Проверь, сохраняются ли дедлайн и отмена входящего запроса. Для конкурентного пути запусти go test -race.',
  ],
  react: [
    /\buse(?:Layout)?Effect\s*\(/,
    'Проверь зависимости эффекта, cleanup, размонтирование и гонку поздних ответов в StrictMode.',
  ],
}

const nextServer = /(?:^|\/)(?:pages\/api\/.*|(?:route|actions?|[^/]+\.server)\.[cm]?[jt]sx?)$/

export function editHints(path, keys, added) {
  const server =
    keys.includes('nextjs') &&
    (nextServer.test(path) || /^\s*['"]use server['"]\s*;?/m.test(added))
  const hints = []
  if (/(?:^|\/)(?:migrations?|drizzle)\//i.test(path))
    hints.push(
      'backend-change-safety — migration path: journal, existing data, transaction locks and recovery',
    )
  if (/(?:^|\/)(?:auth[^/]*|permissions?|security)(?:\/|\.)/i.test(path))
    hints.push(
      'security-threat-model — authorization path: allowed and denied actions, tenant boundaries',
    )
  for (const key of keys) {
    if (!profiles[key]?.match.test(path)) continue
    if (server && ['frontend', 'react'].includes(key)) continue
    const signal = signals[key]
    let hint = signal?.[0].test(added) ? signal[1] : profiles[key].hint
    if (key === 'nextjs' && server)
      hint =
        'backend-change-safety — проверь доступ напрямую в обработчике и изоляцию кэша пользователей.'
    if (key === 'django' && /(?:^|\/)migrations\/[^/]+\.py$/.test(path))
      hint =
        'Сверь sqlmigrate и migrate --plan на тестовой БД, время блокировки и совместимость старого кода.'
    if (key === 'go' && /(?:^|\/)(?:handlers?|server|repository|api)(?:\/|\.go$)/.test(path))
      hint += ' Примени backend-change-safety.'
    if (
      key === 'node' &&
      keys.includes('frontend') &&
      !server &&
      !keys.includes('backend') &&
      !signal[0].test(added)
    )
      continue
    if (key === 'typescript' && /(?:^|\/)tsconfig[^/]*\.json$/.test(path))
      hint =
        'Проверь extends, references и сборку зависимых пакетов с тем же компилятором, что в CI.'
    hints.push('hub-' + key + ' — ' + hint)
  }
  return hints
}

const skip = new Set([
  'node_modules',
  'vendor',
  'dist',
  'build',
  'coverage',
  'venv',
  'target',
  '__pycache__',
  'openspec',
  'fixtures',
  'testdata',
  'dbt_packages',
  'site-packages',
  'out',
])

const manifests = {
  python:
    /^(manage\.py|pyproject\.toml|setup\.(py|cfg)|Pipfile|requirements[^/]*\.txt|uv\.lock)$/,
  typescript: /^tsconfig(?:\.[^/]+)?\.json$/,
  nextjs: /^next\.config\.[mc]?[jt]s$/,
  node: /^package\.json$/,
  go: /^go\.mod$/,
  rust: /^Cargo\.toml$/,
  docker: /^Dockerfile(?:\..+)?$/,
  compose: /^(docker-)?compose\.ya?ml$/,
  terraform: /\.tf(?:\.json)?$/,
  helm: /^Chart\.yaml$/,
  dbt: /^dbt_project\.yml$/,
}

export function isManifest(name) {
  return Object.values(manifests).some((pattern) => pattern.test(name))
}

function inspect(dir, files, path, warnings) {
  const manifestText = (name) => {
    const file = join(dir, name)
    if (statSync(file).size > 1024 * 1024) {
      const message = 'Манифест больше 1 МиБ — ' + portable(join(path, name))
      if (!warnings) throw Error(message)
      warnings.push(message)
      return name === 'package.json' ? '{}' : ''
    }
    return readFileSync(file, 'utf8')
  }
  const found = {}
  const has = (name) => files.includes(name)
  const any = (re) => files.some((name) => re.test(name))
  if (any(manifests.python)) {
    const deps = files
      .filter((f) => /^(pyproject\.toml|requirements[^/]*\.txt|Pipfile)$/.test(f))
      .map((f) => manifestText(f).replace(/#.*$/gm, ''))
      .join('\n')
      .toLowerCase()
    const depends = (name) =>
      new RegExp('(?:^|[\\s"\',])' + name + '(?![a-z0-9_.-])', 'm').test(deps)
    const run = has('uv.lock') ? 'uv run --frozen ' : has('poetry.lock') ? 'poetry run ' : ''
    const checks = []
    if (/\bpytest\b/.test(deps) || has('pytest.ini')) checks.push(run + 'python -m pytest')
    if (/\bruff\b/.test(deps) || has('ruff.toml')) checks.push(run + 'ruff check .')
    if (has('manage.py') && !checks.some((c) => c.includes('pytest')))
      checks.push(run + 'python manage.py test')
    found.python = checks
    if (has('manage.py') || depends('django'))
      found.django = has('manage.py') ? [run + 'python manage.py check'] : []
    if (depends('fastapi')) found.fastapi = []
    if (found.django || found.fastapi || ['flask', 'starlette', 'litestar'].some(depends))
      found.backend = []
  }
  if (any(manifests.typescript)) found.typescript = []
  if (any(manifests.nextjs)) found.nextjs = []
  if (any(manifests.node)) {
    let pkg
    try {
      pkg = JSON.parse(manifestText('package.json'))
      if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new SyntaxError()
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      const message = 'Некорректный ' + portable(join(path, 'package.json'))
      if (!warnings) throw Error(message)
      warnings.push(message)
      pkg = {}
    }
    const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies }
    if (deps.typescript) found.typescript = []
    if (deps.react) found.react = []
    if (deps.next) found.nextjs = []
    const pm =
      /^(npm|pnpm|yarn|bun)(?:@|$)/.exec(pkg.packageManager)?.[1] ||
      (has('pnpm-lock.yaml')
        ? 'pnpm'
        : has('yarn.lock')
          ? 'yarn'
          : any(/^bun\.lockb?$/)
            ? 'bun'
            : null)
    found.node = {
      pm,
      scripts: ['lint', 'typecheck', 'type-check', 'check', 'test', 'build'].filter(
        (k) =>
          typeof pkg.scripts?.[k] === 'string' &&
          !pkg.scripts[k].includes('no test specified'),
      ),
    }
    if (['vue', 'svelte', '@angular/core', 'nuxt', 'preact', 'solid-js'].some((k) => deps[k]))
      found.frontend = []
    if (['@nestjs/core', 'fastify', 'express', 'koa', 'hono'].some((k) => deps[k]))
      found.backend = []
  }
  if (found.nextjs) found.react = []
  if (found.react) found.frontend = []
  if (any(manifests.go)) {
    found.go = ['go test ./...', 'go vet ./...']
    if (
      /github\.com\/(?:gin-gonic\/gin|labstack\/echo|gofiber\/fiber|go-chi\/chi)/.test(
        manifestText('go.mod'),
      )
    )
      found.backend = []
  }
  if (any(manifests.rust)) found.rust = ['cargo fmt --check', 'cargo test']
  if (any(manifests.docker)) found.docker = []
  if (any(manifests.compose)) found.docker = ['docker compose config --quiet']
  if (any(manifests.terraform))
    found.terraform = ['terraform fmt -check', 'terraform validate']
  if (any(manifests.helm)) found.helm = ['helm lint .']
  if (any(manifests.dbt)) found.dbt = ['dbt parse']
  return found
}

export function scan(root, { projects, depth = 3 }, warnings) {
  if (
    !Array.isArray(projects) ||
    !projects.length ||
    !Number.isInteger(depth) ||
    depth < 0 ||
    depth > 6
  )
    throw Error('Проверь projects и depth (0–6) в .hub/config.json')
  const rows = []
  const seen = new Set()
  const queue = projects.map((project) => ({ dir: resolve(root, project), level: 0 }))
  for (let { dir, level, manager, packageProfiles } of queue) {
    if (seen.has(dir)) continue
    seen.add(dir)
    const entries = readdirSync(dir, { withFileTypes: true })
    const files = entries.filter((e) => e.isFile()).map((e) => e.name)
    const path = portable(relative(root, dir)) || '.'
    if (/[\x00-\x1f`|]/.test(path)) throw Error('Недопустимый путь проекта')
    const found = inspect(dir, files, path, warnings)
    if (found.node) {
      manager = found.node.pm || manager || 'npm'
      found.node = found.node.scripts.map((k) => manager + ' run ' + k)
      packageProfiles = [
        'node',
        'typescript',
        'frontend',
        'react',
        'nextjs',
        'backend',
      ].filter((k) => found[k])
    } else if (found.typescript || found.nextjs) {
      for (const key of packageProfiles ?? []) found[key] ??= []
    }
    if (Object.keys(found).length) rows.push({ path, found })
    if (level < depth)
      for (const e of entries) {
        if (e.isDirectory() && !skip.has(e.name) && !e.name.startsWith('.'))
          queue.push({ dir: join(dir, e.name), level: level + 1, manager, packageProfiles })
      }
  }
  return rows.sort((a, b) => a.path.localeCompare(b.path, 'en'))
}
