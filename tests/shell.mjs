import { spawnSync } from 'node:child_process'

// Hook commands come from the generated configuration, never from test payloads.
export function shell(command, options) {
  if (process.platform === 'win32')
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + command + '"'], {
      ...options,
      windowsVerbatimArguments: true,
      windowsHide: true,
    })
  return spawnSync('/bin/sh', ['-c', command], options)
}
