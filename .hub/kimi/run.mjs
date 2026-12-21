// Kimi installs a copy for the whole user account. Never load code from an unrelated cwd.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const [action, scope] = process.argv.slice(2)
const input = readFileSync(0)
const { cwd } = JSON.parse(input)
if (typeof cwd !== 'string' || !isAbsolute(cwd)) process.exit(0)
let root
try {
  root = realpathSync(cwd)
} catch {
  process.exit(0)
}
if (createHash('sha256').update(root).digest('hex') !== scope) process.exit(0)
const config = join(root, '.hub/config.json')
if (
  !lstatSync(join(root, '.hub'), { throwIfNoEntry: false })?.isDirectory() ||
  !lstatSync(config, { throwIfNoEntry: false })?.isFile() ||
  !lstatSync(join(root, 'hub.mjs'), { throwIfNoEntry: false })?.isFile() ||
  JSON.parse(readFileSync(config, 'utf8')).kimi !== true
)
  process.exit(0)
const result = spawnSync(process.execPath, ['hub.mjs', 'hook', action, 'kimi'], {
  cwd: root,
  input,
  stdio: ['pipe', 'inherit', 'inherit'],
})
process.exitCode = result.status ?? 1
