import { portable, inside } from './paths.mjs'
import { containerTools } from './docker.mjs'
import { semgrepTask } from './semgrep.mjs'
import { typeProject, dependencyGraph, affectedConsumers } from './project-config.mjs'
import { migrationChecks } from './migrations.mjs'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, posix } from 'node:path'
import { binary, runChecks } from './runner.mjs'

const stat = (path) => lstatSync(path, { throwIfNoEntry: false })
const unique = (values) => [...new Set(values)]
const cleanFile = (p) => stat(p)?.isFile() && realpathSync(p) === p
const js = /\.[cm]?[jt]sx?$/
const jsTest = /(\.(test|spec)\.[cm]?[jt]sx?$|\/__tests__\/)/
const pyTest = /(^|\/)(tests?|test_[^/]+|[^/]+_test)\.py$/

function pythonTests(files, has, django) {
  const { dirname, join } = posix
  const tests = []
  for (const file of files) {
    if (pyTest.test(file)) {
      tests.push(file)
      continue
    }
    const name = basename(file).replace(/\.pyi?$/, '')
    const dir = dirname(file)
    for (const prefix of unique([
      dir,
      join(dir, 'tests'),
      './tests',
      './tests/unit',
      join(dir, 'tests/unit'),
      join('tests', dir),
      join('tests', dir.replace(/^\.\/src\//, '')),
    ])) {
      for (const test of ['test_' + name + '.py', name + '_test.py']) {
        const path = join(prefix, test)
        if (has(path)) tests.push('./' + path)
      }
    }
    if (django && has(join(dir, 'tests.py'))) tests.push('./' + join(dir, 'tests.py'))
  }
  return unique(tests)
}

function planModule({ cwd, root, keys, files, ancestors, typeOverride, consumer }, tasks, checks, lookup) {
  const has = (name) => cleanFile(join(cwd, name))
  const add = (label, bin, args, kind, skip, cache) => {
    const category = /^(mypy|pyright|tsc|cargo check)/.test(label)
      ? 'types'
      : /^(pytest|django test|jest|vitest|consumer tests|node --test|go test|cargo test)/.test(label)
        ? 'tests'
        : 'lint'
    if (checks[category] !== false) tasks.push({ label, bin, args, kind, skip, cwd, root, cache })
  }
  const local = (name) =>
    lookup(
      name,
      ancestors.map((p) => join(p, 'node_modules/.bin')),
    )
  const python = (name) =>
    lookup(
      name,
      ancestors.map((p) => join(p, '.venv/bin')),
    )
  const py = files.filter((f) => /\.pyi?$/.test(f))
  if (py.length) {
    add('ruff', python('ruff'), ['check', '--no-fix', '--no-cache', '--', ...py])
    const production = py.filter((f) => !pyTest.test(f) && !f.includes('/tests/'))
    if (production.length)
      add('ruff S', python('ruff'), [
        'check',
        '--no-fix',
        '--no-cache',
        '--select',
        'S',
        '--',
        ...production,
      ])
    const mypy = python('mypy')
    const pyright = local('pyright') ?? python('pyright')
    if (pyright && (!mypy || has('pyrightconfig.json'))) add('pyright', pyright, py)
    else add('mypy', mypy, (t) => ['--cache-dir', join(t, 'mypy'), '--', ...py])
    const tests = pythonTests(py, has, keys.includes('django'))
    const pytest = python('pytest')
    if (!tests.length) add('pytest', null, [], null, 'нет связанных тестов')
    else if (!pytest && keys.includes('django') && has('manage.py'))
      add(
        'django test',
        python('python3'),
        [
          'manage.py',
          'test',
          '--noinput',
          ...tests.map((f) => f.slice(2, -3).replaceAll('/', '.')),
        ],
        'django',
      )
    else
      add(
        'pytest',
        pytest,
        ['-q', '-p', 'no:cacheprovider', '--disable-warnings', '--', ...tests],
        'pytest',
      )
  }
  const scripts = files.filter((f) => js.test(f))
  const tsConfigs = files.filter((f) => /^\.\/[tj]sconfig(?:\..+)?\.json$/.test(f))
  if (scripts.length) {
    const biome = local('biome')
    if (biome && (has('biome.json') || has('biome.jsonc') || !local('eslint')))
      add('biome', biome, ['lint', ...scripts])
    else add('eslint', local('eslint'), ['--no-fix', '--', ...scripts], 'eslint')
  }
  if (consumer) {
    const vitest = local('vitest'), jest = local('jest')
    if (vitest) add('vitest consumer',vitest,['run','--maxWorkers=2','--no-cache'],'js')
    else if (jest) add('jest consumer',jest,['--ci','--runInBand','--no-cache'],'js')
    else add('consumer tests',null,[],null,'no Vitest or Jest available')
  }
  if (scripts.length || tsConfigs.length) {
    const selection = typeProject(cwd, typeOverride)
    const config = selection.project ?? [
      'tsconfig.json',
      'tsconfig.app.json',
      'tsconfig.build.json',
      'jsconfig.json',
    ].find(has)
    if (selection.uncertain) add('tsc configuration coverage', null, [], null, 'ambiguous or unavailable CI configuration')
    if (scripts.some(f => jsTest.test(f)))
      add('tsc changed test coverage', null, [], null, 'verify excluded tests using the project test configuration')
    if (config || tsConfigs.length || scripts.some((f) => /\.[cm]?tsx?$/.test(f))) {
      const configs =
        config === 'tsconfig.json' && has('tsconfig.app.json')
          ? ['tsconfig.app.json', ...(has('tsconfig.node.json') ? ['tsconfig.node.json'] : [])]
          : [config]
      for (const project of unique([
        ...configs.filter((p) => p || !tsConfigs.length),
        ...tsConfigs.map((f) => basename(f)),
      ]))
        add('tsc ' + (project ?? ''), local('tsc'), (t) => [
          '--noEmit',
          '--pretty',
          'false',
          '--incremental',
          '--tsBuildInfoFile',
          join(t, 'tsbuildinfo'),
          ...(project ? ['--project', project] : scripts),
        ])
    }
  }
  if (scripts.length) {
    const vitest = local('vitest'),
      jest = local('jest')
    const direct = scripts.filter((f) => jsTest.test(f))
    const sources = scripts.filter((f) => !jsTest.test(f))
    if (vitest) {
      if (sources.length)
        add(
          'vitest related',
          vitest,
          ['related', '--run', '--maxWorkers=2', '--no-cache', ...sources],
          'js',
        )
      if (direct.length)
        add('vitest run', vitest, ['run', '--maxWorkers=2', '--no-cache', ...direct], 'js')
    } else if (jest) {
      if (sources.length)
        add(
          'jest related',
          jest,
          ['--ci', '--runInBand', '--no-cache', '--findRelatedTests', ...sources],
          'js',
        )
      if (direct.length)
        add(
          'jest tests',
          jest,
          ['--ci', '--runInBand', '--no-cache', '--runTestsByPath', ...direct],
          'js',
        )
    } else {
      const tests = unique([
        ...direct,
        ...sources.flatMap((f) =>
          ['test', 'spec'].flatMap((k) =>
            ['.js', '.mjs', '.cjs'].flatMap((ext) => {
              const name = basename(f).replace(js, '') + '.' + k + ext
              return [posix.dirname(f), 'test', 'tests']
                .map((d) => './' + posix.join(d, name))
                .filter(has)
            }),
          ),
        ),
      ])
      add(
        'node --test',
        tests.length ? lookup('node') : null,
        ['--test', ...tests],
        'js',
        'нет Vitest/Jest или парных тестов',
      )
    }
  }
  const go = files.filter((f) => f.endsWith('.go'))
  if (go.length) {
    add('gofmt', lookup('gofmt'), ['-l', ...go], 'format')
    const packages = unique(go.map(posix.dirname))
    const flags = ['-buildvcs=false', ...(!stat(join(cwd, 'vendor')) ? ['-mod=readonly'] : [])]
    add('go vet', lookup('go'), ['vet', ...flags, ...packages], 'vet', undefined, 'go')
    for (const pkg of packages)
      add(
        'go test ' + pkg,
        lookup('go'),
        ['test', ...flags, '-count=1', pkg],
        'go',
        undefined,
        'go',
      )
  }
  if (files.some((f) => f.endsWith('.rs'))) {
    add('cargo fmt', lookup('cargo'), ['fmt', '--', '--check'])
    for (const cmd of ['check', 'test'])
      add(
        'cargo ' + cmd,
        lookup('cargo'),
        [cmd, '--offline', '--locked'],
        undefined,
        undefined,
        'cargo',
      )
  }
  const tf = files.filter((f) => f.endsWith('.tf'))
  if (tf.length)
    for (const file of tf) add('terraform fmt', lookup('terraform'), ['fmt', '-check', file])
  for (const file of files.filter((f) => /^Dockerfile(\.|$)/.test(basename(f))))
    add('hadolint', lookup('hadolint'), [file])
  if (keys.includes('helm') && files.some((f) => /\.ya?ml$/.test(f)))
    add('helm lint', lookup('helm'), ['lint', '.'])
}

function stack(file) {
  if (js.test(file) || /^[tj]sconfig(?:\..+)?\.json$/.test(basename(file)))
    return ['node', 'typescript', 'nextjs']
  if (/\.pyi?$/.test(file)) return ['python']
  if (file.endsWith('.go')) return ['go']
  if (file.endsWith('.rs')) return ['rust']
  if (file.endsWith('.tf')) return ['terraform']
  if (/^Dockerfile(\.|$)/.test(basename(file))) return ['docker']
  if (/\.ya?ml$/.test(file)) return ['helm']
  return []
}

export async function checkFiles(home, files, byDirectory, config) {
  const roots = config.projects.map((p) => resolve(home, p)).sort((a, b) => b.length - a.length)
  const backend = containerTools(binary)
  const lookup = backend?.lookup ?? binary
  const snapshots = []
  const tasks = [],
    groups = new Map(),
    skips = []
  const skip = (reason) => skips.push({ cwd: home, status: 'SKIP', label: 'файл', reason })
  const scopes = [...byDirectory].map(([dir,keys]) => ({path: portable(relative(home,dir)) || '.',keys}))
  const graph = dependencyGraph(home,scopes)
  if (graph.unresolved.length) skip("unresolved local dependency relationships: " + graph.unresolved.length)
  const changed = new Set(files.map(file => scopes.filter(s => inside(resolve(home,s.path),file)).sort((a,b)=>b.path.length-a.path.length)[0]?.path).filter(Boolean))
  const affected = affectedConsumers(graph,changed)
  if (affected.incomplete) skip('consumer traversal limit exceeded')
  for (const consumer of affected.consumers) {
    const cwd = resolve(home,consumer), keys = byDirectory.get(cwd)
    const ancestors=[...byDirectory.keys()].filter(dir=>inside(dir,cwd)).sort((a,b)=>b.length-a.length)
    groups.set(cwd+'\0consumer',{cwd,root:ancestors.at(-1),keys,files:['./tsconfig.json'],ancestors,typeOverride:config.typeProjects?.[consumer],consumer:true})
  }
  for (const [index, file] of unique(files).entries()) {
    const base = roots.find((r) => inside(r, file))
    if (base && realpathSync(base)===base && !stat(file)) skips.push(...migrationChecks(file))
    if (
      !base ||
      realpathSync(base) !== base ||
      !cleanFile(file) ||
      stat(file).nlink !== 1 ||
      /[\x00-\x1f]/.test(file) ||
      /(^|\/)(\.git|\.hg|node_modules|\.venv|vendor|dist|coverage|target|__pycache__)(\/|$)/.test(
        portable(relative(base, file)),
      )
    ) {
      skip('удалён или вне области проверок')
      continue
    }
    if (stat(file).size > 1024 * 1024 || snapshots.length >= 64) {
      skip('лимит 1 МиБ или 64 файла')
      continue
    }
    const input = readFileSync(file)
    skips.push(...migrationChecks(file))
    if (input.includes(0)) {
      skip('двоичный файл')
      continue
    }
    snapshots.push({ file, input, index: index + 1 })
    const keys = stack(file)
    const dirs = []
    for (let d = dirname(file); inside(base, d); d = dirname(d)) {
      if (byDirectory.has(d)) dirs.push(d)
      if (d === base) break
    }
    const cwd = dirs.find((dir) => byDirectory.get(dir).some((k) => keys.includes(k)))
    if (config.checks?.gitleaks !== false)
      tasks.push({
        label: 'gitleaks',
        cwd: cwd ?? dirs[0] ?? base,
        bin: lookup('gitleaks'),
        kind: 'secret',
        index: index + 1,
        input,
        args: [
          'stdin',
          '--no-banner',
          '--no-color',
          '--redact=100',
          '--ignore-gitleaks-allow',
          '--exit-code',
          '42',
          '--timeout',
          '5',
        ],
      })
    if (!cwd) {
      if (keys.length && !keys.includes('helm')) skip('стек не найден')
      continue
    }
    const groupKey = cwd + '\0' + keys[0]
    if (!groups.has(groupKey)) {
      const ancestors = dirs.filter(
        (d) => inside(d, cwd) && byDirectory.get(d).some((k) => keys.includes(k)),
      )
      groups.set(groupKey, {
        cwd,
        keys: byDirectory.get(cwd),
        root: ancestors.at(-1),
        ancestors,
        typeOverride: config.typeProjects?.[portable(relative(home,cwd)) || '.'],
        files: [],
      })
    }
    groups.get(groupKey).files.push('./' + portable(relative(cwd, file)))
  }
  if (config.checks?.semgrep !== false) {
    const scan = semgrepTask(home, snapshots, backend?.lookup)
    if (scan) tasks.push(scan)
  }
  for (const group of groups.values()) planModule(group, tasks, config.checks ?? {}, lookup)
  const results = [...skips, ...(await runChecks(tasks, { backend }))]
  if (!results.length) results.push({ cwd: home, status: 'SKIP', label: 'нет применимых проверок' })
  const lines = new Map()
  for (const { cwd, label, status, reason } of results) {
    const message = [portable(relative(home, cwd)) || '.', status, label, reason]
      .filter(Boolean)
      .join(' · ')
    lines.set(message, (lines.get(message) ?? 0) + 1)
  }
  return {
    details: results.map(r=>({module:portable(relative(home,r.cwd)) || '.',check:r.label==='файл'?'file coverage':r.label==='нет применимых проверок'?'applicable checks':r.label,status:r.status,reason:r.reason ? (r.status==='SKIP'?'Tool unavailable, matching tests absent or coverage requires explicit verification':'Check failed; inspect the selected tool and inputs') : undefined})),
    failed: results.some((r) => r.status === 'FAIL'),
    incomplete: results.some((r) => r.status === 'SKIP'),
    lines: [...lines].map(([s, n]) => (n > 1 ? s + ' ×' + n : s)),
  }
}
