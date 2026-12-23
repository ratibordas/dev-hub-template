import { isDeepStrictEqual } from 'node:util'

const events = { SessionStart: 'start', PostToolUse: 'edit', Stop: 'finish' }
const json = (obj) => JSON.stringify(obj, null, 2) + '\n'
const matcher = (tools) => '^(' + tools.join('|') + ')$'

export const tools = {
  antigravity: [
    'write_file',
    'edit_file',
    'write_to_file',
    'replace_file_content',
    'multi_replace_file_content',
  ],
  kimi: ['Write', 'Edit'],
}

// Antigravity groups handlers by name. Only tool events use nested matcher groups.
export function antigravityConfig(raw) {
  const config = JSON.parse(raw ?? '{}')
  if (!config || Array.isArray(config) || typeof config !== 'object')
    throw Error('Проверь .agents/hooks.json')
  const group = {}
  for (const [event, action] of Object.entries(events)) {
    const handler = {
      type: 'command',
      command: 'node ./hub.mjs hook ' + action + ' antigravity',
      timeout: action === 'start' ? 10 : 120,
    }
    group[event] =
      action === 'edit' ? [{ matcher: matcher(tools.antigravity), hooks: [handler] }] : [handler]
  }
  if (Object.hasOwn(config, 'dev-hub')) {
    const existing = config['dev-hub']
    if (typeof existing?.enabled === 'boolean') group.enabled = existing.enabled
    if (isDeepStrictEqual(existing, group)) return raw
    const legacy = structuredClone(group)
    legacy.Stop[0].timeout = 10
    if (!isDeepStrictEqual(existing, legacy)) throw Error('Изменён dev-hub в .agents/hooks.json')
    return json({ ...config, 'dev-hub': group })
  }
  return json({ ...config, 'dev-hub': group })
}

function plugin(scope) {
  return {
    name: 'dev-hub-' + scope.slice(0, 16),
    version: '1.0.0',
    description: 'Dev Hub · проверки только в привязанном локальном хабе',
    hooks: Object.entries(events).map(([event, action]) => ({
      event,
      ...(action === 'edit' && { matcher: matcher(tools.kimi) }),
      command: 'node ./run.mjs ' + action + ' ' + scope,
      timeout: action === 'start' ? 10 : 120,
    })),
  }
}

export function kimiConfig(raw, scope) {
  const next = plugin(scope)
  if (raw !== undefined) {
    const existing = JSON.parse(raw)
    if (isDeepStrictEqual(existing, next)) return raw
    // A copied hub gets a new binding. Never overwrite a hand-written manifest.
    const old = / ([a-f0-9]{64})$/.exec(existing?.hooks?.[0]?.command)?.[1]
    const legacy = old ? plugin(old) : null
    if (legacy) legacy.hooks.find(h=>h.event==='Stop').timeout = 10
    if (!old || (!isDeepStrictEqual(existing, plugin(old)) && !isDeepStrictEqual(existing, legacy)))
      throw Error('Конфликт .hub/kimi/kimi.plugin.json')
  }
  return json(next)
}

export function normalizeEvent(client, event) {
  if (client !== 'antigravity') return event
  const args = event.toolCall?.args ?? {}
  return {
    session_id: event.conversationId,
    hook_event_name: event.hookEventName,
    cwd: event.cwd || event.workspacePaths?.[0],
    tool_name: event.toolCall?.name,
    tool_input: {
      file_path: args.Path ?? args.TargetFile,
      content: args.Content ?? args.Replacement ?? args.CodeContent ?? args.ReplacementContent,
    },
    tool_response: { error: event.error },
    stop_hook_active:
      event.continuationActive ||
      event.executionNum > 0 ||
      !!event.error ||
      (!!event.terminationReason && event.terminationReason !== 'NO_TOOL_CALL'),
  }
}

export function startOutput(client, context, standard) {
  if (client === 'antigravity')
    return { injectSteps: [{ systemMessage: { systemMessage: context } }] }
  if (client === 'kimi') return { hookSpecificOutput: { additionalContext: context } }
  return standard
}

export function editOutput(client, raw, notes, standard) {
  // Preserve the client's original tool result. Only the appended summary comes from the hub.
  if (client === 'antigravity')
    return { overwriteResult: [raw.result, notes].filter(Boolean).join('\n') }
  if (client === 'kimi')
    return {
      hookSpecificOutput: {
        updatedToolOutput: [raw.tool_output, notes].filter(Boolean).join('\n'),
      },
    }
  return standard
}

export function stopOutput(client, result) {
  if (client === 'antigravity')
    return result.reason ? { decision: 'continue', reason: result.reason } : { decision: 'stop' }
  if (client === 'kimi' && result.reason)
    return {
      hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: result.reason },
    }
  return result
}
