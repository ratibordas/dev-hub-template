import { readFileSync, readdirSync, lstatSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readData } from './project-config.mjs'

export const migrationPath = (input) => {
  const p=input.replaceAll('\\','/')
  return /(?:^|\/)(?:migrations?|drizzle)\//i.test(p) && /(?:\.sql|_journal\.json)$/.test(p)
}
export function migrationChecks(file) {
  if (!migrationPath(file)) return []
  const result = []
  const record = (status, label) => result.push({ cwd: dirname(file), status, label })
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || realpathSync(file) !== file || stat.size > 1024 * 1024)) {
    record('SKIP', 'migration unavailable or deleted; inspect existing history')
    return result
  }
  const sql = stat && file.endsWith('.sql') ? readFileSync(file, 'utf8') : ''
  const dir = file.endsWith('_journal.json') ? dirname(dirname(file)) : dirname(file)
  if (!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory() || realpathSync(dir)!==dir) {record('SKIP','migration directory unavailable');return result}
  const journalPath = join(dir, 'meta/_journal.json')
  if (lstatSync(journalPath, { throwIfNoEntry: false })) {
    const journal = readData(dir, 'meta/_journal.json')
    const entries = journal?.entries
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql'))
    const valid =
      Array.isArray(entries) &&
      entries.length > 0 &&
      entries.every(
        (e, i) =>
        e && e.idx === i &&
          typeof e.tag === 'string' &&
          /^[\w-]+$/.test(e.tag) &&
          files.includes(e.tag + '.sql') &&
          Number.isFinite(e.when) &&
          (!i || e.when > entries[i - 1].when),
      ) &&
      new Set(entries.map((e) => e.tag)).size === entries.length &&
      files.every((f) => entries.some((e) => e.tag + '.sql' === f))
    record(valid ? 'OK' : 'FAIL', 'migration journal integrity')
  } else record('SKIP', 'migration history identity requires a configured journal or baseline')
  if (
    /\b(?:DROP\s+(?:TABLE|COLUMN|INDEX)|TRUNCATE|ALTER\s+TABLE|UPDATE|DELETE\s+FROM|CREATE\s+(?:UNIQUE\s+)?INDEX(?!\s+CONCURRENTLY))\b/i.test(
      sql,
    )
  )
    record(
      'SKIP',
      'potentially blocking or destructive SQL; review locks and expand/contract safety',
    )
  record(
    'SKIP',
    'database rehearsal pending; run hub rehearse with a disposable PostgreSQL plan',
  )
  return result
}
