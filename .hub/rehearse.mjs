import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, lstatSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { binary } from './runner.mjs'
import { inside } from './paths.mjs'

export function rehearsalPlan(root, plan) {
  if (
    !plan ||
    !['baseline', 'upgrade', 'seed', 'assertions', 'legacy', 'lock'].every(
      (k) => typeof plan[k] === 'string',
    )
  )
    throw Error('Provide six SQL files: baseline, upgrade, seed, assertions, legacy, lock')
  return Object.fromEntries(
    Object.entries(plan)
      .filter(([k]) =>
        ['baseline', 'upgrade', 'seed', 'assertions', 'legacy', 'lock'].includes(k),
      )
      .map(([key, name]) => {
        const file = resolve(root, name),
          stat = lstatSync(file, { throwIfNoEntry: false })
        if (
          !inside(root, file) ||
          !stat?.isFile() ||
          stat.size > 1024 * 1024 ||
          realpathSync(file) !== file
        )
          throw Error('SQL fixture must be a regular local file under the plan directory')
        const sql = readFileSync(file, 'utf8')
        if (
          sql.includes('\\') ||
          /\b(?:PROGRAM|COPY|ALTER\s+SYSTEM|CREATE\s+(?:EXTENSION|ROLE|USER)|pg_(?:read|write)_file)\b/i.test(
            sql,
          )
        )
          throw Error('SQL fixture uses an unsupported command')
        return [key, sql]
      }),
  )
}
export function rehearse(root, plan) {
  const sql = rehearsalPlan(root, plan),
    docker = binary('docker')
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(PATH|HOME|USERPROFILE|SystemRoot|DOCKER_HOST|DOCKER_CONTEXT|DOCKER_CONFIG|XDG_RUNTIME_DIR|TMPDIR|TEMP|TMP)$/i.test(
        k,
      ),
    ),
  )
  const run = (args, input, timeout = 15000) =>
    spawnSync(docker, args, {
      input,
      encoding: 'utf8',
      env,
      timeout,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    })
  if (!docker || run(['image', 'inspect', 'dev-hub-postgres:local'], null, 3000).status !== 0)
    return [{ phase: 'prerequisites', status: 'SKIP' }]
  const name = 'hub-rehearse-' + randomUUID(),
    result = []
  const command = [
    'exec',
    '-i',
    name,
    'psql',
    '--no-psqlrc',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'postgres',
    '-d',
    'postgres',
  ]
  const execute = (phase, input, expectFailure = false) => {
    const r = run(command, "SET statement_timeout='5s'; SET lock_timeout='500ms';\n" + input)
    const ok = expectFailure
      ? r.status !== 0 && /lock timeout/.test(r.stderr ?? '')
      : r.status === 0
    result.push({ phase, status: ok ? 'OK' : 'FAIL' })
    if (!ok) throw Error('Rehearsal phase failed')
  }
  try {
    const start = run([
      'run',
      '--detach',
      '--pull=never',
      '--name',
      name,
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--memory=512m',
      '--cpus=1',
      '--pids-limit=128',
      '--user',
      'postgres',
      '--tmpfs',
      '/var/lib/postgresql/data:rw,uid=999,gid=999,size=256m',
      '--tmpfs',
      '/var/run/postgresql:rw,uid=999,gid=999',
      '--tmpfs',
      '/tmp:rw,size=32m',
      '-e',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      'dev-hub-postgres:local',
    ])
    if (start.status !== 0) {
      result.push({ phase: 'startup', status: 'FAIL' })
      return result
    }
    let ready = false
    for (let i = 0; i < 60; i++) {
      const logs = run(['logs', name], null, 2000)
      if (
        (logs.stdout + logs.stderr).includes('init process complete') &&
        run(['exec', name, 'pg_isready', '-U', 'postgres'], null, 2000).status === 0
      ) {
        ready = true
        break
      }
    }
    if (!ready) throw Error('Database not ready')
    execute('fresh', sql.baseline + '\n' + sql.upgrade + '\n' + sql.assertions)
    execute('reset disposable schema', 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    execute(
      'upgrade with existing data',
      sql.baseline + '\n' + sql.seed + '\n' + sql.upgrade + '\n' + sql.assertions,
    )
    execute('previous application compatibility', sql.legacy)
    // A server-side background transaction holds the target lock while the migration runs.
    const hold = run([
      'exec',
      '--detach',
      name,
      'psql',
      '--no-psqlrc',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-c',
      sql.lock + '; SELECT pg_sleep(3);',
    ])
    if (hold.status !== 0) throw Error('Could not start lock holder')
    const wait =
      "DO $$ BEGIN FOR i IN 1..100 LOOP IF EXISTS(SELECT 1 FROM pg_locks WHERE mode='AccessExclusiveLock' AND pid<>pg_backend_pid() AND granted) THEN RETURN; END IF; PERFORM pg_sleep(0.02); END LOOP; RAISE EXCEPTION 'No lock holder'; END $$;"
    execute('lock holder ready', wait)
    execute('bounded competing migration', sql.upgrade, true)
  } catch {
    if (!result.some((r) => r.status === 'FAIL'))
      result.push({ phase: 'execution', status: 'FAIL' })
  } finally {
    if (run(['rm', '--force', name], null, 5000).status !== 0)
      result.push({ phase: 'cleanup', status: 'FAIL' })
  }
  return result
}
