import { dirname, extname, join } from 'node:path'
import { homedir } from 'node:os'
import { readFileSync, writeFileSync } from 'node:fs'
import { binary } from './runner.mjs'

const managed = join(homedir(), '.local/share/dev-hub/semgrep-1.190.0')
const extensions = new Set([
  '.py',
  '.pyi',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.mts',
  '.cts',
  '.tsx',
  '.go',
])
export const semgrepBin = () => binary('semgrep', [join(managed, 'bin')])

// Run outside the project. Project ignore files, rule config and real file names are never imported.
export function semgrepTask(home, snapshots, lookup) {
  const files = snapshots.filter(({ file }) => extensions.has(extname(file)))
  if (!files.length) return
  const bin = lookup ? lookup('semgrep') : semgrepBin()
  const rules = readFileSync(join(home, '.hub/semgrep.yml'))
  return {
    label: 'semgrep',
    kind: 'semgrep',
    bin,
    cwd: home,
    root: bin ? dirname(dirname(bin)) : home,
    args(temp) {
      writeFileSync(join(temp, 'rules.yml'), rules)
      const targets = files.map(({ file, input, index }) => {
        const name = 'file' + index + extname(file)
        writeFileSync(join(temp, name), input)
        return name
      })
      return [
        'scan',
        '--config',
        'rules.yml',
        '--metrics=off',
        '--disable-version-check',
        '--no-git-ignore',
        '--no-rewrite-rule-ids',
        '--jobs=1',
        '--quiet',
        '--json',
        '--error',
        ...targets,
      ]
    },
    result(code, output) {
      if (code !== 0 && code !== 1) return ['FAIL', 'код ' + code]
      let report
      try {
        report = JSON.parse(output)
      } catch {
        return ['FAIL', 'неполный ответ CLI']
      }
      if (!Array.isArray(report?.results) || !Array.isArray(report.errors))
        return ['FAIL', 'неверный формат отчёта']
      const first = report.results[0]
      if (first) {
        const id = /^hub-[a-z-]{1,64}$/.test(first.check_id) ? first.check_id : 'правило'
        const number = /^file(\d+)\.\w+$/.exec(first.path)?.[1]
        const file = files.find((f) => String(f.index) === number)
        const line = Number.isInteger(first.start?.line) ? ' · строка ' + first.start.line : ''
        return [
          'FAIL',
          id +
            ' · совпадений ' +
            report.results.length +
            (file ? ' · файл №' + file.index : '') +
            line,
        ]
      }
      if (code !== 0 || report.errors.length) return ['FAIL', 'ошибка проверки файлов или правил']
      const scanned = new Set(report.paths?.scanned)
      if (!files.every((f) => scanned.has('file' + f.index + extname(f.file))))
        return ['SKIP', 'проверено ' + scanned.size + ' из ' + files.length]
      return ['OK']
    },
  }
}
