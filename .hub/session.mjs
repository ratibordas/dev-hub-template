import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  lstatSync,
  readFileSync,
  writeFileSync,
  realpathSync,
  openSync,
  closeSync,
  constants, renameSync, unlinkSync,
} from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { inside, portable } from './paths.mjs'

const digest = (value) => createHash('sha256').update(value).digest('hex')
function statePath(home, event) {
  if (typeof event.session_id !== 'string' || !event.session_id) return null
  return join(tmpdir(), 'hub-session-' + digest(home + '\0' + event.session_id) + '.json')
}
export function parseStatus(output) {
  const fields = output.split('\0'),
    files = []
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]
    if (!field) continue
    files.push(field.slice(3))
    if (/[RC]/.test(field.slice(0, 2)) && fields[i + 1]) files.push(fields[++i])
  }
  return [...new Set(files)]
}
export function changeSnapshot(home, config, scopes, git = spawnSync, previous = {}) {
  const roots = new Set(config.projects.map((p) => resolve(home, p)))
  for (const scope of scopes) roots.add(resolve(home, scope.path))
  const snapshot = {},
    warnings = [],
    seen = new Set(), deadline = Date.now() + 5000
  for (const root of roots) {
    if (seen.size >= 64 || Date.now() > deadline || Object.keys(snapshot).length >= 256) {warnings.push('SKIP · session discovery budget exceeded'); break}
    const stat = lstatSync(root, { throwIfNoEntry: false })
    if (!stat?.isDirectory() || realpathSync(root) !== root) continue
    const top = git('git', ['--no-optional-locks','-c','core.fsmonitor=false','-C', root, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      timeout: 1500,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    })
    if (top.status !== 0) continue
    const repo = resolve(top.stdout.trim())
    if (seen.has(repo) || !config.projects.some((p) => inside(resolve(home, p), repo) || inside(repo,resolve(home,p))))
      continue
    seen.add(repo)
    const result = git(
      'git',
      ['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false','-C', repo, 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
      { encoding: 'utf8', timeout: 2000, maxBuffer: 1024 * 1024, windowsHide: true },
    )
    if (result.status !== 0) {
      warnings.push('SKIP · Git status unavailable or exceeded its budget')
      continue
    }
    const paths = parseStatus(result.stdout)
    if (paths.length > 256) warnings.push('SKIP · session file limit exceeded')
    for (const name of paths.slice(0, 256)) {
      const file = resolve(repo, name)
      if(!config.projects.some(p=>inside(resolve(home,p),file))) continue
      if (
        !inside(repo, file) ||
        /(?:^|\/)(?:node_modules|\.git|\.venv|vendor)\//.test(portable(name))
      )
        continue
      const info = lstatSync(file, { throwIfNoEntry: false })
      if (!info) snapshot[file] = 'deleted'
      else if (info.isFile() && info.size <= 1024 * 1024 && realpathSync(file) === file)
        snapshot[file] = digest(readFileSync(file))
      else warnings.push('SKIP · session input unavailable or oversized')
    }
  }
  for (const file of Object.keys(previous)) if (!(file in snapshot)) {
    const info=lstatSync(file,{throwIfNoEntry:false})
    if(info?.isFile() && info.size<=1024*1024 && realpathSync(file)===file) snapshot[file]=digest(readFileSync(file))
    else snapshot[file]='deleted'
  }
  return { snapshot, warnings }
}
export function sessionState(home, event) {
  const file = statePath(home, event)
  if (!file) return null
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return { file, data: null }
  if (
    !stat.isFile() ||
    stat.size > 1024 * 1024 ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw Error('Unsafe session state')
  if (Date.now() - stat.mtimeMs > 6 * 3600000) return { file, data: null }
  return { file, data: JSON.parse(readFileSync(file, 'utf8')) }
}
export function lockSession(home,event) {
  const file=statePath(home,event)
  if(!file) return ()=>{}
  let lock=file+'.lock'
  for(let generation=0;generation<16;generation++) {
    let fd
    try {fd=openSync(lock,constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,0o600)} catch(error) {
      if(error.code!=='EEXIST') throw error
      const stat=lstatSync(lock)
      if(!stat.isFile() || stat.size>64 || (process.getuid && stat.uid!==process.getuid())) throw Error('Unsafe session lock')
      const pid=Number(readFileSync(lock,'utf8'))
      if(!Number.isInteger(pid) || pid<1) throw Error('Session lock unavailable')
      try {process.kill(pid,0);throw Error('Session processing already active')} catch(check) {
        if(check.code!=='ESRCH') throw check
        // All contenders choose the same successor. Never unlink another writer's lock.
        lock=file+'.lock-'+digest(lock+':'+stat.ino+':'+stat.mtimeMs+':'+pid)
        continue
      }
    }
    writeFileSync(fd,String(process.pid));closeSync(fd)
    const owned=lock
    return ()=>unlinkSync(owned)
  }
  throw Error('Session recovery limit exceeded')
}
export function saveSession(state,data) {
  if(!state) return
  const temporary=state.file+'.'+process.pid+'.tmp'
  const fd=openSync(temporary,constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,0o600)
  try {writeFileSync(fd,JSON.stringify(data))} finally {closeSync(fd)}
  try {renameSync(temporary,state.file)} catch(error) {unlinkSync(temporary);throw error}
  state.data=data
}
export function beginSession(home, event, config, scopes) {
  const state = sessionState(home, event)
  if (!state || state.data) return
  const { snapshot, warnings } = changeSnapshot(home, config, scopes)
  saveSession(state, { baseline: snapshot, checked: {}, warnings, reviews: [] })
}
export function sessionChanges(baseline, current) {
  return Object.keys(current).filter((file) => current[file] !== baseline[file])
}
