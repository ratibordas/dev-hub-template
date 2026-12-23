import { createHash } from 'node:crypto'

export function assessRisk(files, criticalPaths = []) {
  const reasons = new Set(),
    normalized = files.map((f) => f.replaceAll('\\', '/'))
  let level = 'Green'
  if (
    normalized.some((f) =>
      /(?:^|\/)(?:auth[^/]*|security|migrations?|drizzle)(?:\/|\.)|(?:^|\/)(?:permissions?|secrets?)[^/]*\./i.test(
        f,
      ),
    ) ||
    normalized.some((f) =>
      criticalPaths.some((p) => f === p || f.startsWith(p.replace(/\/$/, '') + '/')),
    )
  ) {
    level = 'Red'
    reasons.add('Access control, migrations, secrets or a configured critical path changed')
  }
  if (
    normalized.some((f) =>
      /(?:^|\/)(?:package(?:-lock)?\.json|go\.(?:mod|sum)|requirements[^/]*|[^/]+\.proto|[^/]*contract[^/]*)$/.test(
        f,
      ),
    )
  ) {
    if (level === 'Green') level = 'Yellow'
    reasons.add('Shared contracts or dependencies changed')
  }
  if (level === 'Green')
    reasons.add('No configured high-risk path matched; content still needs review')
  return {
    level,
    reasons: [...reasons],
    required:
      level === 'Red'
        ? [
            'Negative authorization or failure test',
            'Recovery and mixed-version compatibility evidence',
          ]
        : [],
  }
}

export function combineReviews(reviews, expected = ['cloudflare', 'gstack']) {
  const sources = new Set(['semgrep', 'gitleaks', 'cloudflare', 'gstack']),
    findings = new Map(),
    outcomes = []
  for (const review of reviews) {
    if (
      !sources.has(review.source) ||
      !['OK', 'FAIL', 'SKIP', 'requested'].includes(review.status)
    )
      throw Error('Invalid review outcome')
    outcomes.push({ source: review.source, status: review.status })
    for (const f of review.findings ?? []) {
      if (
        typeof f.location !== 'string' ||
        typeof f.cause !== 'string' ||
        !['confirmed', 'hypothesis'].includes(f.state)
      )
        throw Error('Invalid finding')
      // Keep identity and provenance. Never copy descriptions, source excerpts or raw logs.
      const key = createHash('sha256')
        .update(f.location + '\0' + f.cause)
        .digest('hex')
      const old = findings.get(key)
      findings.set(key, {
        id: key,
        state: old?.state === 'confirmed' ? 'confirmed' : f.state,
        sources: [...new Set([...(old?.sources ?? []), review.source])],
      })
    }
  }
  for (const source of expected)
    if (!outcomes.some((o) => o.source === source)) outcomes.push({ source, status: 'SKIP' })
  return { outcomes, findings: [...findings.values()] }
}

export function readiness(checks, risk, reviews) {
  const complete =
    !checks.failed &&
    !checks.incomplete &&
    !risk.required.length &&
    !reviews.findings.length &&
    reviews.outcomes.every((o) => o.status === 'OK')
  return {
    ready: complete,
    risk,
    checks: checks.details ?? checks.lines,
    reviews,
    status: complete ? 'Ready for acceptance' : 'Evidence incomplete or changes required',
  }
}
