import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMessage } from 'claude-code'

import type { DetailView, FlowItem, FlowTurn, SummaryItem, Taste, WorkKind } from '../types'

const PANE = 'flow'
const TURNS = 60
const ITEMS = 40
const PER_TURN = 5
const EDIT_TOOLS = new Set(['edit', 'write', 'multiedit', 'notebookedit'])
const READ_TOOLS = new Set(['read', 'grep', 'glob', 'ls', 'websearch', 'webfetch'])
const MARK: Record<WorkKind, string> = {
  create: '+',
  change: '~',
  verify: '✓',
  research: '?',
  decision: '·',
  issue: '!',
}
const KINDS = new Set(Object.keys(MARK))

// Bump a tag when its type changes: it declines what an earlier version stored.
const turns = atom({ plugin: 'session-flow', key: 'turns' } as const, [], {
  shape: 'turns-2',
})
const active = atom({ plugin: 'session-flow', key: 'active' } as const, '', {
  shape: 'active-1',
})
const status = atom({ plugin: 'session-flow', key: 'status' } as const, '', {
  shape: 'status-1',
})
const detail = atom(
  { plugin: 'session-flow', key: 'detail' } as const,
  { title: '', body: '', index: -1 } as DetailView,
  { shape: 'detail-1' },
)
// Learned per session: where the chat cannot scroll, presses open inline.
const mode = atom({ plugin: 'session-flow', key: 'mode' } as const, 'auto', {
  shape: 'mode-1',
})

type Block = { type: string; [field: string]: unknown }

function fit(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function shortPath(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts.at(-1) ?? path
}

function fileOfDetail(detail: string): string {
  const cut = detail.indexOf(' :: ')
  return (cut >= 0 ? detail.slice(0, cut) : detail).trim()
}

function fileOf(item: FlowItem): string {
  return fileOfDetail(item.detail ?? '')
}

function textOf(content: readonly Block[]): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }

  return oneLine(parts.join(' '))
}

function promptLabel(text: string): string {
  return fit(oneLine(text).replace(/^#+\s*/, ''), 40)
}

function replyLabel(text: string): string {
  return fit(oneLine(text), 34)
}

function argumentDetail(name: string, input: unknown): string {
  if (input === null || typeof input !== 'object') return ''
  const fields = input as Record<string, unknown>

  if (EDIT_TOOLS.has(name.toLowerCase())) {
    const file = str(fields.file_path) || str(fields.path) || str(fields.notebook_path)
    const change =
      str(fields.new_string) || str(fields.content) || str(fields.new_source) || str(fields.source)

    return fit(`${file}${change ? ` :: ${oneLine(change).slice(0, 90)}` : ''}`, 180)
  }

  for (const key of [
    'command',
    'file_path',
    'path',
    'pattern',
    'query',
    'url',
    'description',
    'skill',
    'prompt',
  ]) {
    const value = str(fields[key])
    if (value.trim()) return fit(oneLine(value), 180)
  }
  for (const value of Object.values(fields)) {
    if (typeof value === 'string' && value.trim()) return fit(oneLine(value), 180)
  }

  return ''
}

function toolLabel(name: string, detail: string): string {
  if (EDIT_TOOLS.has(name.toLowerCase())) {
    const file = shortPath(fileOfDetail(detail))
    return fit(file ? `${name} · ${file}` : name, 34)
  }

  return fit(detail ? `${name} · ${detail}` : name, 34)
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const block of content) {
      if (block !== null && typeof block === 'object') {
        const text = (block as Record<string, unknown>).text
        if (typeof text === 'string') parts.push(text)
      }
    }
    return parts.join(' ')
  }
  return ''
}

function addFact(facts: string, line: string): string {
  const lines = `${facts}${facts ? '\n' : ''}${line}`.split('\n')
  let text = lines.join('\n')
  while (text.length > 2400 && lines.length > 1) {
    lines.shift()
    text = lines.join('\n')
  }
  return text.slice(-2400)
}

function digest(text: string): string {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `${(hash >>> 0).toString(36)}:${text.length}`
}

const TASTE = 'taste'

// Which notes a person opens, and the files under them, kept across sessions
// so the summarizer can lead with what they tend to revisit.
async function recordTaste(
  $: EngineInterface,
  kind: WorkKind,
  path: string,
): Promise<void> {
  try {
    const raw = await $.store.get(TASTE)
    const taste: Taste =
      raw !== null && typeof raw === 'object' ? (raw as Taste) : { clicks: {}, paths: [] }
    const clicks = taste.clicks ?? {}
    taste.clicks = { ...clicks, [kind]: (clicks[kind] ?? 0) + 1 }
    const name = path === '' ? '' : shortPath(path)
    if (name !== '') {
      taste.paths = [name, ...(taste.paths ?? []).filter(one => one !== name)].slice(0, 12)
    }
    await $.store.set(TASTE, taste)
  } catch {
    // A habit is an optimization; the tree works without it.
  }
}

async function tasteLine($: EngineInterface): Promise<string> {
  try {
    const raw = await $.store.get(TASTE)
    if (raw === null || typeof raw !== 'object') return ''
    const taste = raw as Taste
    const kinds = Object.entries(taste.clicks ?? {})
      .filter(([, count]) => typeof count === 'number' && count > 0)
      .sort((a, b) => (b[1] as number) - (a[1] as number))
      .slice(0, 3)
      .map(([kind, count]) => `${kind} (${count})`)
      .join(', ')
    const paths = (taste.paths ?? []).slice(0, 6).join(', ')
    if (kinds === '' && paths === '') return ''

    return (
      `What this person tends to open from earlier sessions: ${kinds || 'nothing yet'}` +
      `${paths === '' ? '' : `; paths they revisit: ${paths}`}. ` +
      'Lead each instruction with the bullets they would act on first.'
    )
  } catch {
    return ''
  }
}

function looksInjected(text: string): boolean {
  return (
    text.startsWith('<system-reminder') ||
    text.startsWith('<local-command') ||
    text.startsWith('<command-name') ||
    text.startsWith('[SYSTEM NOTIFICATION')
  )
}

type DoneResult = { tool_use_id: string; isError?: boolean; text?: string }

function markDone(list: FlowTurn[], results: readonly DoneResult[]): FlowTurn[] {
  if (results.length === 0) return list

  return list.map(turn => {
    const matched = results.filter(result =>
      turn.items.some(item => item.kind === 'tool' && item.target === result.tool_use_id),
    )
    if (matched.length === 0) return turn

    let facts = turn.facts ?? ''
    for (const result of matched) {
      const text = fit(oneLine(result.text ?? ''), 140)
      facts = addFact(facts, `result ${result.tool_use_id}: ${result.isError ? 'ERROR' : 'OK'} ${text}`)
    }

    return {
      ...turn,
      facts,
      items: turn.items.map(item => {
        const result = matched.find(one => one.tool_use_id === item.target)
        if (result === undefined || item.kind !== 'tool') return item

        return {
          ...item,
          done: true,
          isError: result.isError === true,
          result: fit(oneLine(result.text ?? ''), 160),
        }
      }),
    }
  })
}

function ensureTurn(list: FlowTurn[], uuid: string): FlowTurn {
  const last = list.at(-1)
  if (last) return last
  const turn: FlowTurn = {
    key: `start:${uuid}`,
    target: uuid,
    prompt: '(session start)',
    items: [],
    facts: '',
  }

  list.push(turn)

  return turn
}

function turnsFromMessages(messages: readonly SessionMessage[]): FlowTurn[] {
  const out: FlowTurn[] = []

  for (const message of messages) {
    if (!message.uuid) continue

    if (message.role === 'user') {
      const text = oneLine(message.text)
      const results = message.toolResults ?? []
      if (text && results.length === 0 && !looksInjected(text)) {
        out.push({
          key: `u:${message.uuid}`,
          target: message.uuid,
          prompt: promptLabel(text),
          items: [],
          facts: '',
        })
      } else if (results.length > 0) {
        const done = markDone(out, results)
        out.splice(0, out.length, ...done)
      }
      continue
    }

    const turn = ensureTurn(out, message.uuid)
    let facts = turn.facts ?? ''
    const text = oneLine(message.text)

    if (text) {
      const detail = fit(text, 180)
      turn.items.push({
        key: `a:${message.uuid}`,
        target: message.uuid,
        kind: 'assistant',
        label: replyLabel(text),
        detail,
      })
      facts = addFact(facts, `said: ${detail}`)
    }

    for (const use of message.toolUses) {
      const detail = argumentDetail(use.tool, use.input)
      turn.items.push({
        key: `t:${use.tool_use_id}`,
        target: use.tool_use_id,
        kind: 'tool',
        label: toolLabel(use.tool, detail),
        tool: use.tool,
        detail,
        done: use.text !== undefined,
        isError: use.isError === true,
        result: use.text === undefined ? undefined : fit(oneLine(use.text), 160),
      })
      facts = addFact(facts, `tool ${use.tool}: ${detail}`)
      if (use.text !== undefined) {
        facts = addFact(
          facts,
          `result ${use.tool_use_id}: ${use.isError === true ? 'ERROR' : 'OK'} ${fit(oneLine(use.text), 140)}`,
        )
      }
    }

    turn.facts = facts
  }

  return out
    .map(turn => ({ ...turn, items: turn.items.slice(-ITEMS) }))
    .slice(-TURNS)
}

function targetFor(item: SummaryItem, turn: FlowTurn): string {
  const tools = turn.items.filter(one => one.kind === 'tool')

  if ((item.kind === 'create' || item.kind === 'change') && tools.length > 0) {
    const tokens = item.text.match(/[A-Za-z0-9_.\-/]+/g) ?? []
    for (const token of tokens) {
      const match = tools.find(one => {
        const file = fileOf(one)
        return file !== '' && (file.includes(token) || shortPath(file) === shortPath(token))
      })
      if (match) return match.target
    }
  }
  if (item.kind === 'verify') {
    const bash = [...tools].reverse().find(one => (one.tool ?? '').toLowerCase() === 'bash')
    if (bash) return bash.target
  }

  return tools.at(-1)?.target ?? turn.items.at(-1)?.target ?? turn.target
}

function heuristicSummary(turn: FlowTurn): SummaryItem[] {
  const edits: Array<{ item: FlowItem; create: boolean }> = []
  const research: FlowItem[] = []
  const tools: FlowItem[] = []
  const notes: FlowItem[] = []

  for (const item of turn.items) {
    if (item.kind === 'assistant') {
      notes.push(item)
      continue
    }
    tools.push(item)
    const lower = (item.tool ?? '').toLowerCase()
    if (EDIT_TOOLS.has(lower)) {
      const path = fileOf(item)
      if (path !== '' && !edits.some(one => fileOf(one.item) === path)) {
        edits.push({ item, create: lower === 'write' })
      }
    } else if (READ_TOOLS.has(lower)) {
      research.push(item)
    }
  }

  const out: SummaryItem[] = []
  for (const entry of edits.slice(-4)) {
    const detail = entry.item.detail ?? ''
    const gist = detail.includes(' :: ') ? (detail.split(' :: ')[1] ?? '') : ''
    const file = shortPath(fileOf(entry.item))
    out.push({
      kind: entry.create ? 'create' : 'change',
      text: fit(`${file}${gist ? ` — ${gist}` : ' — updated'}`, 64),
      target: entry.item.target,
    })
  }
  if (research.length > 0) {
    out.push({
      kind: 'research',
      text: `read/search ×${research.length}`,
      target: research[0]!.target,
    })
  }
  const bash = [...tools].reverse().find(one => (one.tool ?? '').toLowerCase() === 'bash')
  if (bash !== undefined && out.length < PER_TURN) {
    out.push({ kind: 'verify', text: fit(bash.label, 44), target: bash.target })
  }
  const note = notes.at(-1)
  if (note !== undefined && out.length < PER_TURN) {
    out.push({ kind: 'decision', text: fit(note.label, 44), target: note.target })
  }
  if (out.length === 0) {
    out.push({ kind: 'decision', text: 'no summarized work yet', target: turn.target })
  }

  return out.slice(0, PER_TURN)
}

function displaySummary(turn: FlowTurn): SummaryItem[] {
  return turn.summary !== undefined && turn.summary.length > 0
    ? turn.summary
    : heuristicSummary(turn)
}

type FlowPoint = { turn: FlowTurn; item?: SummaryItem; key: string }

function buildPoints(list: readonly FlowTurn[]): FlowPoint[] {
  const out: FlowPoint[] = []
  for (const turn of list) {
    out.push({ turn, key: turn.key })
    displaySummary(turn).forEach((item, i) => {
      out.push({ turn, item, key: `s:${turn.key}:${i}` })
    })
  }

  return out
}

function fmtInput(input: Record<string, unknown>): string {
  let text: string
  try {
    text = JSON.stringify(input, null, 2) ?? ''
  } catch {
    text = ''
  }

  return text.length > 2400 ? `${text.slice(0, 2399)}…` : text
}

const BODY_CAP = 6000

// Reads the point's own message afresh so the panel shows the real text, not
// just the one-line note that named it.
async function showDetail($: EngineInterface, cursor: number): Promise<void> {
  const list = await read($, turns)
  const points = buildPoints(list)
  if (points.length === 0) return
  const index = Math.max(0, Math.min(cursor, points.length - 1))
  const point = points[index]
  if (point === undefined) return

  const { turn, item } = point
  let title = ''
  let body = ''
  let messages: readonly SessionMessage[] | undefined
  try {
    const got = await $.session.messages({ last: 300 })
    if (Array.isArray(got)) messages = got
  } catch {
    // The stored snippets stand in for a transcript it could not read.
  }

  if (item === undefined) {
    const source = messages?.find(one => one.uuid === turn.target)
    const notes = displaySummary(turn)
      .map(one => `${MARK[one.kind]} ${one.text}`)
      .join('\n')
    title = `instruction · ${fit(turn.prompt, 40)}`
    body = `${source?.text ?? turn.prompt}\n\nWork:\n${notes || '(nothing yet)'}`
  } else {
    const raw = turn.items.find(one => one.target === item.target)
    if (raw?.kind === 'tool') {
      const use = messages
        ?.flatMap(one => one.toolUses)
        .find(one => one.tool_use_id === raw.target)
      const tool = use?.tool ?? raw.tool ?? 'tool'
      const result = use?.text ?? raw.result ?? ''
      const isError = use?.isError === true || raw.isError === true
      title = `${tool} · ${fit(item.text, 44)}`
      body = [
        raw.detail === undefined ? '' : `call:\n${raw.detail}`,
        use === undefined ? '' : `input:\n${fmtInput(use.input)}`,
        result === '' ? '' : `result (${isError ? 'error' : 'ok'}):\n${result.slice(0, 3000)}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    } else {
      const source = messages?.find(one => one.uuid === raw?.target)
      title = `reply · ${fit(item.text, 44)}`
      body = source?.text ?? raw?.detail ?? item.text
    }
  }

  body = body.length > BODY_CAP ? `${body.slice(0, BODY_CAP - 1)}…` : body
  await update($, active, () => point.key)
  await update($, detail, () => ({ title, body, index }))
}

function parseSummary(text: string, count: number): Map<number, SummaryItem[]> | undefined {
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start < 0 || end <= start) return undefined

  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed)) return undefined

  const out = new Map<number, SummaryItem[]>()
  for (const raw of parsed) {
    if (raw === null || typeof raw !== 'object') continue
    const entry = raw as Record<string, unknown>
    const index = typeof entry.index === 'number' ? entry.index : -1
    if (index < 0 || index >= count || !Array.isArray(entry.items)) continue

    const items: SummaryItem[] = []
    for (const value of entry.items) {
      if (value === null || typeof value !== 'object') continue
      const item = value as Record<string, unknown>
      const textValue = typeof item.text === 'string' ? oneLine(item.text).slice(0, 160) : ''
      if (textValue === '') continue
      const kind =
        typeof item.kind === 'string' && KINDS.has(item.kind) ? (item.kind as WorkKind) : 'decision'
      items.push({ kind, text: textValue, target: '' })
    }
    if (items.length > 0) out.set(index, items.slice(0, PER_TURN))
  }

  return out.size > 0 ? out : undefined
}

let summarizing = false

async function summarize($: EngineInterface): Promise<void> {
  if (summarizing) return
  summarizing = true

  try {
    const list = await read($, turns)
    const focus = list
      .filter(turn => (turn.facts ?? '') !== '' && turn.summaryOf !== digest(turn.facts ?? ''))
      .slice(-10)
    if (focus.length === 0) return

    let model = ''
    try {
      model = await $.session.model()
    } catch {
      return
    }
    if (model === '') return

    const prompt = focus
      .map(
        (turn, index) =>
          `[${index}]\nInstruction: ${turn.prompt}\nWork log:\n${turn.facts ?? ''}`,
      )
      .join('\n\n')
    const taste = await tasteLine($)
    const system =
      'You turn a coding session work log into a short tree for a person who will adjust the result later. ' +
      'For each instruction, write 2-5 bullets about what was actually done and what it was about: files created or modified and the gist of each change, key decisions, verification results, and unresolved issues. ' +
      'Never recite tool calls, raw commands, file reads, or implementation trivia. ' +
      'Each bullet is at most 20 words and uses the same language as the instruction. ' +
      'Kinds: create, change, verify, research, decision, issue. ' +
      (taste === '' ? '' : `${taste} `) +
      'Return only JSON: [{"index":0,"items":[{"kind":"change","text":"..."}]}]'

    const reply = await $.model.complete({
      model,
      prompt,
      system,
      effort: 'low',
      maxTokens: 1600,
      timeoutMs: 45000,
    })
    if (!reply.isAnswered) return

    const parsed = parseSummary(reply.text, focus.length)
    if (parsed === undefined) return

    await update($, turns, current =>
      current.map(turn => {
        const index = focus.findIndex(one => one.key === turn.key)
        const items = index < 0 ? undefined : parsed.get(index)
        if (items === undefined || items.length === 0) return turn

        return {
          ...turn,
          summary: items.map(item => ({ ...item, target: targetFor(item, turn) })),
          summaryOf: digest(turn.facts ?? ''),
        }
      }),
    )
  } catch {
    // The fast summary stays; the next /flow tries again.
  } finally {
    summarizing = false
  }
}

async function backfill($: EngineInterface): Promise<void> {
  const readBack = await $.session.messages({ last: 300 })
  if (!Array.isArray(readBack)) return
  await update($, turns, () => turnsFromMessages(readBack))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'flow',
      description:
        'Open the session flow pane (/flow | open | close | widget | resummarize | jump <n>[.<m>] | show <n>[.<m>])',
    })
    await backfill($).catch(() => undefined)

    return next(e)
  })

  on('command.run', { command: 'flow' }, async ($, e) => {
    const arg = (e.args ?? '').trim()
    const pane = (await $.ui.panes()).find(one => one.id === PANE)
    const visible = pane?.isShown === true

    if (arg === 'jump' || arg.startsWith('jump ')) {
      const spec = arg.slice(4).trim()
      const [turnPart, notePart] = spec.split('.')
      const n = Number(turnPart)
      const m = Number(notePart ?? '1')
      const list = await read($, turns)
      const turn = Number.isInteger(n) && n >= 1 ? list[list.length - n] : undefined
      if (turn === undefined) {
        return { text: 'Usage: /flow jump <n>[.<m>] — n counts from the newest instruction.' }
      }

      const items = displaySummary(turn)
      const note = Number.isInteger(m) && m >= 1 ? items[m - 1] : undefined
      const targets = note === undefined ? [turn.target] : [note.target, turn.target]
      let deny = ''
      for (const target of targets) {
        try {
          const moved = await $.ui.scroll({ to: { requestId: target }, block: 'center' })
          if (moved.deny === undefined) {
            deny = ''
            break
          }
          deny = moved.deny
        } catch (error) {
          deny = error instanceof Error ? error.message : String(error)
        }
      }

      const raw =
        note === undefined ? undefined : turn.items.find(one => one.target === note.target)
      const detail =
        raw === undefined
          ? (note?.text ?? turn.prompt)
          : `${raw.tool ?? 'reply'}: ${raw.detail ?? raw.label}${raw.result === undefined ? '' : `\nresult: ${raw.result}`}`

      const layout = e.presentation.isFullscreen ? 'fullscreen' : 'main screen'
      const hint = e.presentation.isFullscreen
        ? ''
        : ' — this layout cannot scroll the chat; start a session with CLAUDE_CODE_NO_FLICKER=1 to jump'

      if (deny !== '' && !e.presentation.isFullscreen) {
        await update($, mode, () => 'inline')
      }

      return {
        text:
          deny === ''
            ? `Jumped to #${n}${note === undefined ? '' : `.${m}`}: ${turn.prompt}`
            : `Could not jump (${layout}: ${deny})${hint}\n${detail}`,
      }
    }

    if (arg === 'show' || arg.startsWith('show ')) {
      const spec = arg.slice(4).trim()
      const [turnPart, notePart] = spec.split('.')
      const n = Number(turnPart)
      const m = Number(notePart ?? '0')
      const list = await read($, turns)
      const turn = Number.isInteger(n) && n >= 1 ? list[list.length - n] : undefined
      if (turn === undefined) {
        return { text: 'Usage: /flow show <n>[.<m>] — n counts from the newest instruction.' }
      }

      const points = buildPoints(list)
      let index = points.findIndex(one => one.turn === turn && one.item === undefined)
      if (index < 0) return { text: 'This turn is no longer held.' }
      if (Number.isInteger(m) && m >= 1) index += m
      if (index >= points.length || points[index]?.turn !== turn) {
        return { text: `Turn #${n} has no note ${m}.` }
      }
      if (pane === undefined || pane.isShown !== true) {
        await $.ui.open({
          id: PANE,
          title: 'Session flow',
          columns: 52,
          focus: true,
          closeOnEscape: true,
        })
      }
      await showDetail($, index)

      return {
        text: `Showing #${n}${notePart === undefined ? '' : `.${m}`} — p/n to page, b back to the tree.`,
      }
    }

    if (arg === 'close' || (arg === '' && visible)) {
      if (pane) await $.ui.close({ id: PANE })

      return { text: pane ? 'Session flow closed.' : 'Session flow is not open.' }
    }

    if (arg === 'resummarize') {
      await update($, turns, list => list.map(turn => ({ ...turn, summary: undefined, summaryOf: undefined })))
    }

    const extra: { placement?: 'widget' } = arg === 'widget' ? { placement: 'widget' } : {}
    const opened = await $.ui.open({
      id: PANE,
      title: 'Session flow',
      columns: 52,
      focus: true,
      closeOnEscape: true,
      ...extra,
    })
    $.clock.after(0, () => {
      void summarize($)
    })

    if (!opened.isPlaced) {
      return { text: `Session flow is open but undrawn: ${opened.reason}` }
    }

    const layout = e.presentation.isFullscreen
      ? 'fullscreen layout'
      : 'main-screen layout (the chat cannot scroll; CLAUDE_CODE_NO_FLICKER=1 enables jumping)'

    return {
      text:
        arg === 'widget'
          ? 'Session flow minimized to a widget (desktop app); /flow opens it again.'
          : `Session flow opened — ${layout}; click a node, Esc closes it.`,
    }
  })

  // Sees every press in the pane before the Button's own closure: the status
  // line confirms the click reached the plugin at all.
  on('ui.press', { requestId: PANE }, async ($, e, next) => {
    await update($, status, () => `press: ${e.element}`)

    return next(e)
  })

  // Escape (and the close mark) walk one level up: a detail page returns to
  // the tree, and only then does Escape hide the pane.
  on('ui.close', { id: PANE }, async ($, e, next) => {
    if (e.origin.kind !== 'unload') {
      const view = await read($, detail)
      if (view.index >= 0) {
        await update($, detail, () => ({ title: '', body: '', index: -1 }))
        await update($, status, () => '')

        return { value: undefined }
      }
    }

    return next(e)
  })

  on('session.append', async ($, e, next) => {
    // The main conversation only; a subagent's rows would leaf the same tree.
    if (e.agentId === undefined) {
      let change: ((list: FlowTurn[]) => FlowTurn[]) | undefined

      if (e.message.type === 'user' && e.message.isMeta !== true) {
        const text = textOf(e.message.content)
        const results = e.message.content
          .filter(block => block.type === 'tool_result' && typeof block.tool_use_id === 'string')
          .map(block => ({
            tool_use_id: block.tool_use_id as string,
            isError: block.is_error === true,
            text: resultText(block.content),
          }))
        if (text && results.length === 0 && !looksInjected(text)) {
          change = list =>
            [
              ...list,
              {
                key: `u:${e.uuid}`,
                target: e.uuid,
                prompt: promptLabel(text),
                items: [],
                facts: '',
              },
            ].slice(-TURNS)
        } else if (results.length > 0) {
          change = list => markDone(list, results)
        }
      } else if (e.message.type === 'assistant') {
        const text = textOf(e.message.content)
        const uses = e.message.content.filter(block => block.type === 'tool_use')
        if (text || uses.length > 0) {
          change = list => {
            const copy = [...list]
            const turn = ensureTurn(copy, e.uuid)
            const items: FlowItem[] = [...turn.items]
            let facts = turn.facts ?? ''

            if (text) {
              const detail = fit(oneLine(text), 180)
              items.push({
                key: `a:${e.uuid}`,
                target: e.uuid,
                kind: 'assistant',
                label: replyLabel(text),
                detail,
              })
              facts = addFact(facts, `said: ${detail}`)
            }
            for (const block of uses) {
              const target = typeof block.id === 'string' ? block.id : ''
              if (target === '') continue
              const name = typeof block.name === 'string' ? block.name : 'tool'
              const detail = argumentDetail(name, block.input)
              items.push({
                key: `t:${target}`,
                target,
                kind: 'tool',
                label: toolLabel(name, detail),
                tool: name,
                detail,
              })
              facts = addFact(facts, `tool ${name}: ${detail}`)
            }

            copy[copy.length - 1] = { ...turn, items: items.slice(-ITEMS), facts }
            return copy
          }
        }
      }

      if (change) await update($, turns, change)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, turns)
    const selected = await read($, active)
    const note = await read($, status)
    const view = await read($, detail)
    const modeValue = await read($, mode)
    const total = list.reduce((sum, turn) => sum + turn.items.length, 0)

    if (e.props.placement === 'widget') {
      const last = list.at(-1)
      const tail = last === undefined ? undefined : displaySummary(last).at(-1)

      return (
        <Box flexDirection="column">
          <Text bold>{`${list.length} turns · ${total} ops`}</Text>
          <Text dimColor>{last ? `● ${last.prompt}` : 'No turns yet'}</Text>
          <Text dimColor>{tail ? `${MARK[tail.kind]} ${tail.text}` : ''}</Text>
        </Box>
      )
    }

    if (view.index >= 0) {
      const back = async () => {
        await update($, detail, () => ({ title: '', body: '', index: -1 }))
        await update($, status, () => '')
      }

      return (
        <Box flexDirection="column">
          <Text bold>{view.title}</Text>
          <Text dimColor>p/n page · b or Esc back to tree</Text>
          <Box flexDirection="row">
            <Button key="d:back" plain hotkey="b" onPress={back}>
              {'‹ tree'}
            </Button>
            <Button key="d:prev" plain hotkey="p" onPress={() => showDetail($, view.index - 1)}>
              {'‹ prev'}
            </Button>
            <Button key="d:next" plain hotkey="n" onPress={() => showDetail($, view.index + 1)}>
              {'next ›'}
            </Button>
          </Box>
          <Text>{view.body}</Text>
        </Box>
      )
    }

    const points = buildPoints(list)
    const pointIndex = new Map(points.map((one, i) => [one.key, i] as const))

    // The row that answers first wins; later targets stand in where a surface
    // no longer holds the first (resumed or compacted transcripts). Where no
    // row scrolls, the pane switches to that point's own text instead.
    const press = async (
      key: string,
      index: number,
      targets: readonly string[],
      label: string,
      kind?: WorkKind,
      path?: string,
    ) => {
      if (kind !== undefined) void recordTaste($, kind, path ?? '')

      let moved = false
      let deny = ''
      if (modeValue === 'auto') {
        for (const target of targets) {
          try {
            const result = await $.ui.scroll({ to: { requestId: target }, block: 'center' })
            if (result.deny === undefined) {
              moved = true
              deny = ''
              break
            }
            deny = result.deny
          } catch (error) {
            deny = error instanceof Error ? error.message : String(error)
          }
        }
      }
      if (moved) {
        $.ui.toast(`→ ${fit(label, 60)}`)
        await update($, active, () => key)
        await update($, status, () => '')

        return
      }

      // Learned here once: no transcript scroll in this session's layout, so
      // later presses go straight to the inline view.
      if (deny !== '' && modeValue !== 'inline') {
        await update($, mode, () => 'inline')
        $.ui.toast(`No scroll: ${deny} — inline views from now on`)
      }
      await showDetail($, index)
    }

    return (
      <Box flexDirection="column">
        <Text bold>Session flow</Text>
        <Text dimColor>{`${list.length} turns · ${
          modeValue === 'inline'
            ? 'inline mode · click a note to view it here'
            : e.props.isFocused
              ? 'keys: 1-9 jump · Tab/Enter press · Esc close'
              : 'pane has no keys — ctrl+x tab (or /flow open) to focus it'
        }`}</Text>
        {e.viewport?.isFullscreen === false && (
          <Text dimColor>main-screen layout: the chat cannot scroll; restart with CLAUDE_CODE_NO_FLICKER=1 for jumpable rows</Text>
        )}
        {note !== '' && <Text dimColor>{note}</Text>}
        {list.length === 0 && <Text dimColor>No turns yet.</Text>}
        {list.map((turn, turnIndex) => {
          const items = displaySummary(turn)
          const isSelected = selected === turn.key
          // 1 is the newest instruction, 9 the ninth newest.
          const recency = list.length - turnIndex

          return (
            <Box key={turn.key} flexDirection="column">
              <Box>
                <Button
                  key={`p-${turn.key}`}
                  plain
                  autoFocus={turnIndex === list.length - 1 ? true : undefined}
                  hotkey={recency <= 9 ? String(recency) : undefined}
                  onPress={() =>
                    press(
                      turn.key,
                      pointIndex.get(turn.key) ?? 0,
                      [turn.target, ...turn.items.map(one => one.target)].slice(0, 3),
                      turn.prompt,
                    )
                  }
                >
                  {`${isSelected ? '▸' : '●'} ${turn.prompt}`}
                </Button>
              </Box>
              {items.map((item, i) => {
                const key = `s:${turn.key}:${i}`
                const connector = selected === key ? '▸' : i === items.length - 1 ? '└─' : '├─'
                const raw = turn.items.find(one => one.target === item.target)

                return (
                  <Box key={`b:${key}`}>
                    <Button
                      key={key}
                      plain
                      dimColor
                      onPress={() =>
                        press(
                          key,
                          pointIndex.get(key) ?? 0,
                          [item.target],
                          item.text,
                          item.kind,
                          raw === undefined ? '' : fileOf(raw),
                        )
                      }
                    >
                      {`  ${connector} ${MARK[item.kind]} ${item.text}`}
                    </Button>
                  </Box>
                )
              })}
            </Box>
          )
        })}
      </Box>
    )
  })
}
