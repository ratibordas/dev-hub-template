import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { inside, portable } from './paths.mjs'

const image = 'dev-hub-checks:local'
const flags = [
  'run',
  '--rm',
  '--pull=never',
  '--network=none',
  '--read-only',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--pids-limit=256',
  '--memory=2g',
  '--cpus=2',
  '--tmpfs',
  '/tmp:rw,exec,nosuid,nodev,size=512m',
  '--user',
  String(process.getuid?.() || 1000),
]
const names = [
  'node',
  'ruff',
  'mypy',
  'pyright',
  'pytest',
  'python3',
  'eslint',
  'biome',
  'tsc',
  'jest',
  'vitest',
  'go',
  'gofmt',
  'cargo',
  'terraform',
  'hadolint',
  'helm',
  'semgrep',
  'gitleaks',
]

// Only the local client receives connection settings. Never pass the host environment to checks.
const clientEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(PATH|SystemRoot|USERPROFILE|HOME|LOCALAPPDATA|APPDATA|TEMP|TMP|TMPDIR|XDG_RUNTIME_DIR|DOCKER_CONFIG|DOCKER_CONTEXT|DOCKER_HOST)$/i.test(
      key,
    ),
  ),
)
function probe(docker, args, timeout = 4000) {
  const r = spawnSync(docker, args, {
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    env: clientEnv,
    windowsHide: true,
  })
  return r.status === 0 ? r.stdout.trim() : ''
}
export function containerTools(binary) {
  const native =
    process.platform === 'darwin'
      ? '/usr/bin/sandbox-exec'
      : process.platform === 'linux'
        ? '/usr/bin/bwrap'
        : null
  if (process.env.DEV_HUB_RUNNER !== 'docker' && native && existsSync(native)) return
  // A docs-only edit or disabled checks should never start a container.
  let ready
  return {
    lookup(...args) {
      ready ??= connect(binary)
      return ready.lookup(...args)
    },
    get docker() {
      return ready?.docker
    },
    get prefix() {
      return ready?.prefix
    },
    get skip() {
      return ready?.skip
    },
  }
}

function connect(binary) {
  const skip = (reason) => ({ skip: reason, lookup: () => undefined })
  const docker = binary('docker')
  if (!docker) return skip('Docker unavailable')
  const endpoint =
    process.env.DOCKER_HOST ||
    probe(docker, ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])
  if (!/^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/i.test(endpoint))
    return skip('local Docker endpoint required')
  const prefix = ['--host', endpoint]
  // Probe the image once. The image must be explicitly prepared by the user.
  const probeCode =
    "const fs=require('node:fs');for(const n of process.argv.slice(1))if(process.env.PATH.split(':').some(d=>{try{fs.accessSync(d+'/'+n,1);return true}catch{return false}})) console.log(n)"
  // Allow for a cold engine within the 120 s edit hook (4 s context + 18 s probe + 90 s batch).
  const available = new Set(
    probe(
      docker,
      [...prefix, ...flags, '--entrypoint', 'node', image, '-e', probeCode, ...names],
      18000,
    ).split(/\s+/),
  )
  if (!available.has('node')) return skip('start local Docker and prepare ' + image)
  return {
    docker,
    prefix,
    lookup(name, dirs = []) {
      for (const dir of dirs) {
        const file = path.join(dir, name)
        try {
          if (statSync(file).isFile()) return file
        } catch {}
      }
      return available.has(name) ? name : undefined
    },
  }
}

export function dockerCommand(backend, task, temp, args, env, platform = path) {
  const { root = task.cwd, cwd, kind, bin } = task
  const local = (base, file, dir) => {
    if (!inside(base, file, platform)) throw Error('Path outside check mount')
    return platform.posix.join(dir, portable(platform.relative(base, file), platform))
  }
  const scan = kind === 'semgrep' || kind === 'secret'
  const work = scan ? '/tmp' : local(root, cwd, '/project')
  const command = platform.isAbsolute(bin) ? local(root, bin, '/project') : bin
  const mount = (source, target) => {
    if (/[\r\n\0"]/.test(source)) throw Error('Unsupported mount path')
    return ['--mount', 'type=bind,"src=' + source + '",dst=' + target + ',readonly']
  }
  const mounts =
    kind === 'secret' ? [] : kind === 'semgrep' ? mount(temp, '/inputs') : mount(root, '/project')
  const name = 'dev-hub-' + randomUUID()
  const options = []
  for (const [key, value] of Object.entries(env)) {
    if (key === 'PATH' || key === 'GOMODCACHE') continue
    const mapped =
      key === 'PYTHONPATH' ? work : platform.isAbsolute(value) ? local(temp, value, '/tmp') : value
    options.push('--env', key + '=' + mapped)
  }
  const params = args.map((arg) => (platform.isAbsolute(arg) ? local(temp, arg, '/tmp') : arg))
  const argv = [
    backend.docker,
    ...backend.prefix,
    ...flags,
    '--name',
    name,
    '--interactive',
    ...mounts,
    '--workdir',
    kind === 'semgrep' ? '/inputs' : work,
    ...options,
    '--entrypoint',
    command,
    image,
    ...params,
  ]
  return {
    argv,
    env: clientEnv,
    cleanup: () =>
      spawnSync(backend.docker, [...backend.prefix, 'rm', '--force', name], {
        env: clientEnv,
        timeout: 3000,
        windowsHide: true,
        stdio: 'ignore',
      }),
  }
}
