import { dockerCommand } from './docker.mjs'
import { spawn } from 'node:child_process'
import { accessSync, constants, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'

const macProfile = [
  '(version 1)(allow default)',
  '(deny network*)(deny file-write*)',
  '(allow file-write* (subpath (param "TEMP")) (literal "/dev/null"))',
  '(deny file-read-data (require-all (subpath (param "HOME")) (require-not (subpath (param "ROOT"))) (require-not (subpath (param "TEMP"))) (require-not (subpath (param "GOMODS"))) (require-not (subpath (param "NODE")))))',
].join('\n')

function isolate(root, temp, command, args) {
  const user = homedir()
  if (process.platform === 'darwin')
    return [
      '/usr/bin/sandbox-exec',
      '-D',
      'TEMP=' + temp,
      '-D',
      'ROOT=' + root,
      '-D',
      'HOME=' + user,
      '-D',
      'GOMODS=' + join(user, 'go/pkg/mod'),
      '-D',
      'NODE=' + dirname(process.execPath),
      '-p',
      macProfile,
      command,
      ...args,
    ]
  if (process.platform === 'linux')
    return [
      '/usr/bin/bwrap',
      '--die-with-parent',
      '--unshare-all',
      '--ro-bind',
      '/',
      '/',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      '--tmpfs',
      '/run',
      '--bind',
      temp,
      temp,
      command,
      ...args,
    ]
  return []
}

const paths = [
  ...new Set([
    dirname(process.execPath),
    ...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute),
    ...(process.platform === 'win32'
      ? []
      : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']),
  ]),
]
export function binary(name, local = []) {
  for (const dir of [...local, ...paths]) {
    const candidate = join(dir, process.platform === 'win32' ? name + '.exe' : name)
    try {
      accessSync(candidate, constants.X_OK)
      if (statSync(candidate).isFile()) return candidate
    } catch {
      /* Try the next installed tool. */
    }
  }
}

// Never forward untrusted stdout, test names, source snippets or environment variables.
function execute(argv, cwd, env, input, timeout, structured, cleanup) {
  return new Promise((resolve) => {
    const [command, ...args] = argv
    const child = spawn(command, args, {
      cwd,
      env,
      detached: process.platform !== 'win32',
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let output = '',
      expired = false
    const kill = () => {
      if (child.pid)
        try {
          if (process.platform === 'win32') child.kill('SIGKILL')
          else process.kill(-child.pid, 'SIGKILL')
        } catch {
          /* already exited */
        }
    }
    const timer = setTimeout(() => {
      expired = true
      kill()
      cleanup?.()
    }, timeout)
    const max = structured ? 1024 * 1024 : 32768
    if (structured) child.stderr.resume()
    for (const stream of structured ? [child.stdout] : [child.stdout, child.stderr])
      stream.on('data', (data) => {
        if (output.length < max) output += data.toString('utf8', 0, max - output.length)
      })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', () => {
      clearTimeout(timer)
      resolve({ error: 'не удалось запустить изоляцию' })
    })
    child.on('exit', kill)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, output, expired })
    })
  })
}

export async function runChecks(tasks, { budget = 90000, limit = 30000, backend } = {}) {
  const until = Date.now() + budget
  const results = []
  // Only related compiler invocations in the same module share a disposable cache.
  const temps = new Map()
  try {
    for (const task of tasks) {
      const { label, cwd, root = cwd, bin, args, input, kind } = task
      const record = (status, reason = '') => results.push({ label, cwd, status, reason })
      if (!bin) {
        record('SKIP', backend?.skip ?? task.skip ?? 'инструмент отсутствует')
        continue
      }
      if (Date.now() >= until) {
        record('SKIP', 'истёк общий лимит')
        continue
      }
      const key = task.cache ? cwd + '\0' + task.cache : task
      if (!temps.has(key)) temps.set(key, realpathSync(mkdtempSync(join(tmpdir(), 'hub-check-'))))
      const temp = temps.get(key)
      const env = {
        PATH: paths.join(delimiter),
        HOME: temp,
        TMPDIR: temp,
        TMP: temp,
        TEMP: temp,
        CI: '1',
        LANG: 'en_US.UTF-8',
        NO_COLOR: '1',
        ...(kind === 'semgrep' && {
          SEMGREP_SEND_METRICS: 'off',
          SEMGREP_ENABLE_VERSION_CHECK: '0',
          SEMGREP_SETTINGS_FILE: join(temp, 'settings.yml'),
          XDG_CACHE_HOME: temp,
        }),
        NEXT_TELEMETRY_DISABLED: '1',
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONNOUSERSITE: '1',
        ...(kind === 'pytest' && { PYTHONPATH: cwd }),
        GOPROXY: 'off',
        GOSUMDB: 'off',
        GOTOOLCHAIN: 'local',
        GOENV: 'off',
        GOTELEMETRY: 'off',
        GOMODCACHE: join(homedir(), 'go/pkg/mod'),
        GOCACHE: join(temp, 'gocache'),
        GOPACKAGESDRIVER: 'off',
        CARGO_NET_OFFLINE: 'true',
        CARGO_TARGET_DIR: join(temp, 'target'),
      }
      const params = typeof args === 'function' ? args(temp) : args
      const container = backend?.docker
        ? dockerCommand(backend, task, temp, params, env)
        : undefined
      const argv = container?.argv ?? isolate(root, temp, bin, params)
      if (!argv.length || !binaryAt(argv[0])) {
        record('SKIP', 'нет изоляции')
        continue
      }
      const { error, code, expired, output } = await execute(
        argv,
        kind === 'secret' || kind === 'semgrep' ? temp : cwd,
        container?.env ?? env,
        input,
        Math.max(1, Math.min(limit, until - Date.now())),
        !!task.result,
        container?.cleanup,
      )
      if (error) record('FAIL', error)
      else if (expired) record('FAIL', 'таймаут')
      else if (task.result) record(...task.result(code, output))
      else if (kind === 'secret' && code === 42)
        record('FAIL', 'возможный секрет' + (task.index ? ' · файл №' + task.index : ''))
      else if (kind === 'format' && code === 0 && output.trim())
        record('FAIL', 'нужно форматирование')
      else if (
        (kind === 'pytest' && code === 5) ||
        (kind === 'go' && code === 0 && output.includes('[no test files]')) ||
        (kind === 'js' && /^No test(s| files) found/im.test(output)) ||
        (kind === 'django' && code === 0 && /^Ran 0 tests/m.test(output)) ||
        (kind === 'eslint' && code === 0 && /File ignored because/.test(output))
      )
        record('SKIP', kind === 'eslint' ? 'файл исключён конфигурацией' : 'нет подходящих тестов')
      else if (code !== 0) {
        const diagnostic = output.match(/\b(?:TS\d{3,6}|[EFWBS]\d{3,4})\b/)?.[0]
        const line = output.match(
          /(?:\.(?:pyi?|[cm]?[jt]sx?|go)[:(]|^\s+)(\d{1,7})(?=[:,)]|: error)/m,
        )?.[1]
        const details = [
          code === null ? 'процесс остановлен' : 'код ' + code,
          diagnostic,
          line && 'строка ' + line,
        ]
        record('FAIL', details.filter(Boolean).join(' · '))
      } else record('OK')
    }
  } finally {
    for (const temp of temps.values()) rmSync(temp, { recursive: true, force: true, maxRetries: 2 })
  }
  return results
}

function binaryAt(file) {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}
