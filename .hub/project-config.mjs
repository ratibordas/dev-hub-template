import { readFileSync, lstatSync, realpathSync } from 'node:fs'
import { resolve, join, relative } from 'node:path'
import { inside, portable } from './paths.mjs'

export function readData(root, file) {
  const path = resolve(root, file)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (
    !inside(root, path) ||
    !stat?.isFile() ||
    stat.size > 1024 * 1024 ||
    realpathSync(path) !== path
  )
    return null
  try {
    let text=readFileSync(path, 'utf8')
    if (/(?:^|\/)[tj]sconfig[^/]*\.json$/.test(file)) {
      text=text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,token=>token.startsWith('"')?token:' ')
      text=text.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g,token=>token===','?'':token)
    }
    const parsed=JSON.parse(text)
    return parsed && typeof parsed==='object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function typeProject(cwd, override) {
  const pkg = readData(cwd, 'package.json')
  const script = pkg?.scripts?.typecheck ?? pkg?.scripts?.['type-check']
  const match =
    typeof script === 'string' &&
    /^(?:node\s+\.\/node_modules\/typescript\/bin\/tsc|tsc)(?:\s+--noEmit)?\s+(?:-p|--project)\s+([\w./-]+)(?:\s+--noEmit)?$/.exec(
      script,
    )
  const selected = override ?? match?.[1]
  if (!selected) return { project: null, uncertain: !!script }
  if (!readData(cwd, selected)) return { project: null, uncertain: true }
  return { project: portable(relative(cwd, resolve(cwd, selected))), uncertain: false }
}

export function dependencyGraph(home, scopes) {
  const modules = scopes
    .filter((s) => s.keys.includes('node'))
    .map((s) => ({
      path: s.path,
      root: resolve(home, s.path),
      pkg: readData(resolve(home, s.path), 'package.json'),
      ts: readData(resolve(home, s.path), 'tsconfig.json'),
    }))
  const edges = [],
    unresolved = []
  const workspaceMember=(parent,child)=> {
    const list=Array.isArray(parent.pkg?.workspaces)?parent.pkg.workspaces:parent.pkg?.workspaces?.packages
    const path=portable(relative(parent.root,child.root))
    return Array.isArray(list) && list.some(p=> typeof p==='string' && (p===path || (p.endsWith('/*') && path.startsWith(p.slice(0,-1)) && !path.slice(p.length-1).includes('/'))))
  }
  for (const consumer of modules) {
    if (lstatSync(join(consumer.root,'tsconfig.json'),{throwIfNoEntry:false}) && !consumer.ts) unresolved.push({consumer:consumer.path,source:'unreadable TypeScript configuration'})
    if(consumer.ts?.extends) unresolved.push({consumer:consumer.path,source:'inherited TypeScript configuration needs verification'})
    const add = (target, source) => {
      const providers = modules
        .filter((m) => m !== consumer && (m.root === target || inside(m.root, target)))
        .sort((a, b) => b.root.length - a.root.length)
      const provider = providers[0]
      if (!provider) {
        unresolved.push({ consumer: consumer.path, source })
        return
      }
      if (!edges.some((e) => e.consumer === consumer.path && e.provider === provider.path))
        edges.push({ consumer: consumer.path, provider: provider.path, source })
    }
    for (const [name, version] of Object.entries({
      ...consumer.pkg?.dependencies,
      ...consumer.pkg?.devDependencies,
      ...consumer.pkg?.peerDependencies,
    })) {
      if (typeof version !== 'string') continue
      if (version.startsWith('file:')) add(resolve(consumer.root, version.slice(5)), 'file')
      else if (version.startsWith('workspace:') || modules.some(parent=>workspaceMember(parent,consumer) && modules.some(m=>m.pkg?.name===name && workspaceMember(parent,m)))) {
        const candidates = modules.filter((m) => m.pkg?.name === name)
        if (candidates.length === 1) add(candidates[0].root, 'workspace')
        else unresolved.push({ consumer: consumer.path, source: 'workspace' })
      }
    }
    for (const ref of Array.isArray(consumer.ts?.references) ? consumer.ts.references : [])
      if (typeof ref.path === 'string')
        add(
          resolve(consumer.root, ref.path.replace(/\/tsconfig[^/]*\.json$/, '')),
          'reference',
        )
    for (const values of Object.values(consumer.ts?.compilerOptions?.paths ?? {}))
      if (Array.isArray(values))
        for (const v of values)
          if (typeof v === 'string') {
            const target = resolve(
              consumer.root,
              consumer.ts.compilerOptions.baseUrl ?? '.',
              v.replace(/\*.*$/, ''),
            )
            if (!inside(consumer.root, target)) add(target, 'paths')
          }
  }
  return { edges, unresolved }
}

export function affectedConsumers(graph, changed, limit = 64) {
  const visited = new Set(changed),
    consumers = []
  const queue = [...changed]
  for (let i = 0; i < queue.length; i++)
    for (const edge of graph.edges) {
      if (edge.provider !== queue[i] || visited.has(edge.consumer)) continue
      visited.add(edge.consumer)
      if (consumers.length === limit) return { consumers, incomplete: true }
      consumers.push(edge.consumer)
      queue.push(edge.consumer)
    }
  return { consumers, incomplete: false }
}
