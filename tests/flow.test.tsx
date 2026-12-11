import type { SessionMessage } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'session-flow',
  component: 'Pane',
  requestId: 'flow',
  props: {
    title: 'Session flow',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const HISTORY: SessionMessage[] = [
  { role: 'user', text: '介绍下无边界画布', toolUses: [], uuid: 'msg-1' },
  {
    role: 'assistant',
    text: '无边界画布的核心是视口只是世界坐标的一个窗口。',
    toolUses: [{ tool_use_id: 'tool-2', tool: 'Bash', input: { command: 'ls' }, text: 'ok' }],
    uuid: 'msg-2',
  },
]

test('one instruction draws as a root with a summary of its work under it', async ($, on) => {
  on('session.messages', () => ({ value: HISTORY }))
  on('command.register', () => ({ value: { command: 'flow' } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ key: 'p-u:msg-1' })).toBeDefined()
  expect(await ui.find({ key: 's:u:msg-1:0' })).toBeDefined()
  expect(await ui.find({ key: 's:u:msg-1:1' })).toBeDefined()

  await ui.unmount()
})

test('pressing a node settles its jump', async ($, on) => {
  on('session.messages', () => ({ value: HISTORY }))
  on('command.register', () => ({ value: { command: 'flow' } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'p-u:msg-1' })
  expect(await ui.find({ key: 'd:back' })).toBeDefined()
  await ui.press({ key: 'd:back' })
  await ui.press({ key: 's:u:msg-1:0' })
  expect(await ui.find({ key: 'd:next' })).toBeDefined()

  await ui.unmount()
})

test('where the chat cannot scroll, a press opens the point inline', async ($, on) => {
  on('session.messages', () => ({ value: HISTORY }))
  on('command.register', () => ({ value: { command: 'flow' } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 's:u:msg-1:0' })

  expect(await ui.find({ key: 'd:back' })).toBeDefined()
  expect(await ui.find({ key: 'd:next' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Bash/ })).toBeDefined()

  await ui.unmount()
})

test('the widget seat draws a glance, not the tree', async ($, on) => {
  on('session.messages', () => ({ value: HISTORY }))
  on('command.register', () => ({ value: { command: 'flow' } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({
    ...PANE,
    surface: 'desktop',
    props: { ...PANE.props, placement: 'widget' },
  })

  expect(await ui.find({ type: 'Text', text: /turns/ })).toBeDefined()
  await ui.unmount()
})
