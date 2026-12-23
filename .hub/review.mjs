import { portable, inside } from './paths.mjs'
import { createHash } from 'node:crypto'
import { lstatSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'

// Empty, private, one-shot marker. No conversation text, code or file names are saved.
function marker(home, event) {
  if (typeof event.session_id !== 'string' || !event.session_id) return
  const hash = createHash('sha256')
    .update(JSON.stringify([home, event.session_id]))
    .digest('hex')
  return join(tmpdir(), 'hub-review-' + hash)
}
export function reviewNames(config) {
  if (config.autoCheck === false) return []
  return [
    config.reviews?.cloudflare !== false && 'cloudflare-security-audit',
    config.reviews?.gstack !== false && 'gstack-review',
  ].filter(Boolean)
}
function request(names) {
  return (
    'Перед финальным ответом выполни в этой сессии одно ревью итоговых изменений задачи. Только чтение. Прочитай и примени ' +
    names.map((n) => '.agents/skills/' + n + '/SKILL.md').join(' и ') +
    '. Сверь результат с выполненными проверками. Укажи для каждого прохода результат или причину пропуска в итоговом ответе вместе с ответом на исходный запрос. Read docs/change-checks.md for the session readiness report and version-bound review-result submission. Не запускай другие модели, не публикуй и не правь файлы.'
  )
}
export function queueReview(home, event, config, files) {
  const names = reviewNames(config)
  if (
    !names.length ||
    !files.some((file) =>
      config.projects.some((p) => {
        const root = resolve(home, p)
        if (!inside(root, file)) return false
        const path = portable(relative(root, file))
        return path && !/^(\.\.|\.git|vendor|node_modules|\.venv)(\/|$)/.test(path)
      }),
    )
  )
    return
  const file = marker(home, event)
  if (!file) return request(names)
  try {
    writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') return request(names)
  }
  return (
    'В конце хода хаб запросит единое ревью через ' +
    names.join(' и ') +
    '. Если завершающий хук недоступен, примени эти скиллы перед ответом самостоятельно.'
  )
}

export function finishReview(home, event, config, gemini) {
  const file = marker(home, event)
  if (!file) return {}
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size !== 0 || (process.getuid && stat.uid !== process.getuid()))
    return {}
  try {
    unlinkSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
  const names = reviewNames(config)
  if (event.stop_hook_active || !names.length || Date.now() - stat.mtimeMs > 6 * 3600000) return {}
  return { decision: gemini ? 'deny' : 'block', reason: request(names) }
}
