import path from 'node:path'

// Store relative paths with / so maps, profile matching and tool arguments agree.
export function portable(name, platform = path) {
  return platform.sep === '\\' ? name.replaceAll('\\', '/') : name
}

export function inside(root, file, platform = path) {
  const rel = platform.relative(root, file)
  return !platform.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + platform.sep)
}
