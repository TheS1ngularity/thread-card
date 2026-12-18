// The card logic with made-up sources: no Orca, no files, no CLI.
import { assert, test } from 'orca/testing'
import { createCards } from './cards.ts'
import { clipboardTools } from './clipboard.ts'
import { draftFor } from './draft.ts'
import { parseShortstat, readChanges } from './git.ts'
import { findProgram, tidy } from './programs.ts'
import { cliCommand, readHistory, readStateSince, stepsIn, summarize, type History } from './history.ts'
import { createPlanStore, mergePlans, samePlan } from './plans.ts'
import type { Step } from './protocol.ts'
import { localPath, pickSelected, userDataDir, type Selected } from './selected-thread.ts'

const A = '11111111-2222-4333-8444-555555555555'
const B = '66666666-7777-4888-9999-aaaaaaaaaaaa'
type Chat = Extract<Selected, { kind: 'chat' }>
const chat = (sessionId: string, title: string): Chat => ({
  kind: 'chat',
  sessionId,
  title,
  agent: 'claude',
  hostId: 'local',
  workspacePath: null,
  startedAt: 500,
  openedAt: {},
  neighbours: []
})
/** A history; `steps` is shorthand for "the agent wrote this one checklist". */
const history = ({ steps, ...over }: Partial<History> & { steps?: Step[] } = {}): History => ({
  limited: false,
  lastError: null,
  plans: steps && steps.length > 0 ? [steps] : [],
  agent: 'claude',
  state: 'done',
  question: null,
  lastUser: 'hello',
  earlierUser: [],
  lastAssistant: 'hi',
  runningTool: null,
  ...over
})

test('answers at once with the title, then with the history', async () => {
  let now = 1_000
  const reads: string[] = []
  const cards = createCards({
    selected: async () => chat(A, 'First thread'),
    history: async (id) => (reads.push(id), history()),
    now: () => now
  })
  const first = await cards.get()
  assert.equal(first.kind === 'thread' && first.loading, true)
  assert.equal(first.kind === 'thread' && first.title, 'First thread')
  await cards.idle()
  const second = await cards.get()
  assert.equal(second.kind === 'thread' && second.lastAssistant, 'hi')
  assert.equal(second.kind === 'thread' && second.loading, false)
  assert.deepEqual(reads, [A])
  // Still fresh: no second read until the resting time has passed.
  now += 5_000
  await cards.get()
  await cards.idle()
  assert.deepEqual(reads, [A])
  now += 20_000
  await cards.get()
  await cards.idle()
  assert.deepEqual(reads, [A, A])
})

test('follows a switch to another thread and remembers the one before', async () => {
  let selected = chat(A, 'First thread')
  const reads: string[] = []
  const cards = createCards({
    selected: async () => selected,
    history: async (id) => (reads.push(id), history({ lastUser: `asked in ${id}` })),
    now: () => 1_000
  })
  await cards.get()
  await cards.idle()
  selected = chat(B, 'Second thread')
  const switched = await cards.get()
  assert.equal(switched.kind === 'thread' && switched.title, 'Second thread')
  assert.equal(switched.kind === 'thread' && switched.lastUser, null)
  await cards.idle()
  selected = chat(A, 'First thread')
  const back = await cards.get()
  assert.equal(back.kind === 'thread' && back.lastUser, `asked in ${A}`)
  // A switch back reads that thread again at once, even though its card is still fresh.
  await cards.idle()
  assert.deepEqual(reads, [A, B, A])
  await cards.get()
  await cards.idle()
  assert.deepEqual(reads, [A, B, A])
})

test('reads more often while the agent works, and force reads now', async () => {
  let now = 1_000
  let count = 0
  const cards = createCards({
    selected: async () => chat(A, 'Busy'),
    history: async () => (count++, history({ state: 'working' })),
    now: () => now
  })
  await cards.get()
  await cards.idle()
  now += 4_000
  await cards.get()
  await cards.idle()
  assert.equal(count, 2)
  const forced = await cards.get(true)
  assert.equal(count, 3)
  assert.equal(forced.kind === 'thread' && forced.state, 'working')
})

test('keeps the last known card and names the problem when a read fails', async () => {
  let fail = false
  let now = 1_000
  const cards = createCards({
    selected: async () => chat(A, 'Flaky'),
    history: async () => {
      if (fail) throw new Error('The Orca CLI printed nothing.')
      return history()
    },
    now: () => now
  })
  await cards.get(true)
  fail = true
  const card = await cards.get(true)
  assert.equal(card.kind === 'thread' && card.problem, 'The Orca CLI printed nothing.')
  assert.equal(card.kind === 'thread' && card.lastAssistant, 'hi')
})

test('says why when no chat is selected or Orca cannot be read', async () => {
  let selected: Selected = { kind: 'other', detail: 'The selected tab is not a chat thread.' }
  const cards = createCards({ selected: async () => selected, history: async () => history(), now: () => 0 })
  assert.deepEqual(await cards.get(), {
    kind: 'none',
    reason: 'not-a-chat',
    detail: 'The selected tab is not a chat thread.'
  })
  selected = { kind: 'unreadable', detail: 'nope' }
  assert.deepEqual(await cards.get(), { kind: 'none', reason: 'unreadable', detail: 'nope' })
})

const WS = 'ws-1::/repo'
const HOST = 'runtime:host-1'
const chatTab = { id: `structured-agent-session-${A}`, entityId: A, contentType: 'agent-session', label: 'Auto title', agentSessionAgent: 'codex' }
/** Orca state as the plugin reads it: `domain|key` to value. */
const parts = (over: Record<string, unknown> = {}) => {
  const all: Record<string, unknown> = {
    'workspaceSession|["activeWorktreeId"]': WS,
    [`workspaceSession|${JSON.stringify(['activeGroupIdByWorktree', WS])}`]: 'g1',
    [`workspaceSession|${JSON.stringify(['tabGroups', WS])}`]: [{ id: 'g1', activeTabId: chatTab.id }],
    [`workspaceSession|${JSON.stringify(['unifiedTabs', WS])}`]: [
      chatTab,
      { id: 'term-1', entityId: 'term-1', contentType: 'terminal', label: 'zsh' }
    ],
    ...over
  }
  return (domain: string, key: readonly string[]) => all[`${domain}|${JSON.stringify(key)}`]
}
const local = (name: string) => `workspaceSession|${JSON.stringify([name, WS])}`
const hosted = (name: string) => `workspaceSessionsByHostId|${JSON.stringify([HOST, name, WS])}`

test('picks the selected chat out of Orca state, preferring a custom label', () => {
  assert.deepEqual(pickSelected(parts()), {
    kind: 'chat',
    sessionId: A,
    title: 'Auto title',
    agent: 'codex',
    hostId: null,
    workspacePath: '/repo',
    startedAt: null,
    openedAt: {},
    neighbours: []
  })
  const renamed = parts({ [local('unifiedTabs')]: [{ ...chatTab, customLabel: 'Mine' }] })
  assert.equal((pickSelected(renamed) as { title: string }).title, 'Mine')
})

test('in a workspace on a paired Orca, an old selection is not trusted', () => {
  const remote = parts({
    'workspaceSession|["activeWorkspaceExecutionHostId"]': HOST,
    [local('tabGroups')]: undefined,
    [local('unifiedTabs')]: undefined,
    [local('activeGroupIdByWorktree')]: undefined,
    [hosted('activeGroupIdByWorktree')]: 'g9',
    [hosted('tabGroups')]: [{ id: 'g9', activeTabId: `structured-agent-session-${B}` }],
    [hosted('unifiedTabs')]: [
      { id: `structured-agent-session-${B}`, entityId: B, contentType: 'agent-session', label: 'Far away', executionHostId: HOST }
    ]
  })
  assert.deepEqual(pickSelected(remote), { kind: 'remote', workspace: 'repo' })
})

test('in a workspace on a paired Orca, the card says it cannot follow and reads nothing', async () => {
  const reads: string[] = []
  const cards = createCards({
    selected: async () => ({ kind: 'remote', workspace: 'evaluator' }),
    history: async (id) => (reads.push(id), history()),
    now: () => 1_000
  })
  const card = await cards.get()
  assert.equal(card.kind === 'none' && card.reason, 'remote')
  assert.match(card.kind === 'none' ? card.detail : '', /"evaluator" runs on another machine/)
  await cards.idle()
  assert.deepEqual(reads, [])
})

test('a thread Orca named after the agent is a chat like any other', async () => {
  const named = 'claude_62dfef2b_6cb7_41de_897b_f246404c9880'
  const tab = { ...chatTab, id: `structured-agent-session-${named}`, entityId: named }
  const picked = pickSelected(
    parts({ [local('tabGroups')]: [{ id: 'g1', activeTabId: tab.id }], [local('unifiedTabs')]: [tab, chatTab] })
  )
  assert.equal(picked.kind === 'chat' ? picked.sessionId : picked.kind, named)
  // The same thread as a neighbour of another one.
  const beside = pickSelected(parts({ [local('unifiedTabs')]: [chatTab, { ...tab, lastFocusedAt: 5 }] }))
  assert.deepEqual(beside.kind === 'chat' ? beside.neighbours.map((item) => item.sessionId) : [], [named])
  const calls: (readonly string[])[] = []
  await readHistory(named, null, async (args) => {
    calls.push(args)
    return JSON.stringify({ result: { entries: [] } })
  })
  assert.deepEqual(calls, [['agent', 'read', `orca_session_id:${named}`, '--limit', '100', '--json']])
  // Nothing that could be read as an option or a path gets through.
  for (const bad of ['--help', 'a b c d e f g', '../../etc/passwd', 'short', `${named};rm`]) {
    const odd = { ...chatTab, id: `structured-agent-session-${bad}`, entityId: bad }
    const result = pickSelected(parts({ [local('tabGroups')]: [{ id: 'g1', activeTabId: odd.id }], [local('unifiedTabs')]: [odd] }))
    assert.equal(result.kind, 'other')
    await assert.rejects(readHistory(bad, null, async () => '{}'))
  }
})

test('with no tab named by a tab group, the workspace own record of the selected tab is used', () => {
  const noGroupTab = { [local('tabGroups')]: [{ id: 'g1', activeTabId: null }], [local('activeTabIdByWorktree')]: chatTab.id }
  const picked = pickSelected(parts(noGroupTab))
  assert.equal(picked.kind === 'chat' ? picked.sessionId : picked.kind, A)
  // Two groups and none marked as the active one.
  const split = pickSelected(
    parts({
      [local('tabGroups')]: [{ id: 'g1', activeTabId: 'term-1' }, { id: 'g2', activeTabId: chatTab.id }],
      [local('activeGroupIdByWorktree')]: 'gone',
      [local('activeTabIdByWorktree')]: chatTab.id
    })
  )
  assert.equal(split.kind === 'chat' ? split.sessionId : split.kind, A)
  // A tab that was closed since is not believed.
  const closed = pickSelected(parts({ ...noGroupTab, [local('unifiedTabs')]: [] }))
  assert.deepEqual(closed, { kind: 'other', detail: 'No chat thread is selected.' })
})

test('a terminal tab, no tab, no workspace or an odd layout is not a chat', () => {
  const terminal = parts({ [local('tabGroups')]: [{ id: 'g1', activeTabId: 'term-1' }] })
  assert.equal(pickSelected(terminal).kind, 'other')
  assert.equal(pickSelected(parts({ [local('tabGroups')]: [{ id: 'g1', activeTabId: null }] })).kind, 'other')
  assert.equal(pickSelected(parts({ 'workspaceSession|["activeWorktreeId"]': null })).kind, 'other')
  assert.equal(pickSelected(parts({ [local('tabGroups')]: 'nonsense' })).kind, 'other')
  assert.equal(pickSelected(() => undefined).kind, 'other')
})

test('finds Orca data on each platform, and Orca own setting wins', () => {
  assert.equal(userDataDir({ ORCA_USER_DATA_PATH: '/x/orca' }, 'linux', '/home/u'), '/x/orca')
  assert.match(userDataDir({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'win32', 'C:\\Users\\u'), /Roaming[\\/]orca$/)
  assert.match(userDataDir({}, 'darwin', '/Users/u'), /Application Support[\\/]orca$/)
  assert.match(userDataDir({}, 'linux', '/home/u'), /\.config[\\/]orca$/)
})

const read = (entries: unknown[], state: string | null = 'done') => ({ ok: true, result: { agent: 'claude', state, entries } })

test('boils a history down: last messages, open question, running tool', () => {
  const summary = summarize(
    read(
      [
        { kind: 'message', role: 'user', text: 'one' },
        { kind: 'message', role: 'assistant', text: 'reply one' },
        { kind: 'question', text: 'old question', pending: false },
        { kind: 'message', role: 'user', text: 'two' },
        { kind: 'message', role: 'system', text: 'ignored' },
        { kind: 'message', role: 'assistant', text: 'reply two' },
        { kind: 'question', text: 'Which one?', pending: true },
        { kind: 'tool', name: 'Bash', state: 'running' }
      ],
      'working'
    )
  )
  assert.deepEqual(summary, {
    limited: false,
    lastError: null,
    plans: [],
    agent: 'claude',
    state: 'working',
    question: 'Which one?',
    lastUser: 'two',
    earlierUser: ['one'],
    lastAssistant: 'reply two',
    runningTool: 'Bash'
  })
  assert.equal(summarize(read([{ kind: 'tool', name: 'Bash', state: 'completed' }])).runningTool, null)
  assert.equal(summarize(read([{ kind: 'message', role: 'user', text: 'x'.repeat(9000) }])).lastUser?.length, 4000)
  assert.throws(() => summarize({ ok: true }))
})

test('asks the CLI for one thread only, and refuses anything that is not a session id', async () => {
  const calls: (readonly string[])[] = []
  const run = async (args: readonly string[]) => (calls.push(args), JSON.stringify(read([])))
  await readHistory(A, 'local', run)
  await readHistory(A, 'runtime:host-1', run)
  await readHistory(A, 'runtime:bad id --json', run)
  assert.deepEqual(calls, [
    ['agent', 'read', `orca_session_id:${A}`, '--limit', '100', '--json'],
    ['agent', 'read', `orca_session_id:${A}`, '--environment', 'host-1', '--limit', '100', '--json'],
    ['agent', 'read', `orca_session_id:${A}`, '--limit', '100', '--json']
  ])
  await assert.rejects(() => readHistory('--environment x', null, run))
  await assert.rejects(() => readHistory(A, null, async () => 'not json'))
  await assert.rejects(
    () => readHistory(A, null, async () => JSON.stringify({ ok: false, error: { message: 'No such agent.' } })),
    /No such agent/
  )
})

test('finds the CLI that ships with the Orca app, and never falls back to a bare name', () => {
  const here = process.platform === 'win32' ? 'C:\\Apps\\orca\\Orca.exe' : '/opt/orca/orca'
  const named = process.platform === 'win32' ? 'X:\\tools\\orca.exe' : '/x/tools/orca'
  const win = { execPath: here, platform: 'win32' }
  assert.equal(cliCommand({ ORCA_CLI_COMMAND: named }, win, () => true), named)
  // A relative or missing ORCA_CLI_COMMAND is not trusted.
  assert.match(cliCommand({ ORCA_CLI_COMMAND: 'orca.exe' }, win, () => true) ?? '', /bin[\\/]orca\.exe$/)
  assert.match(cliCommand({}, win, (path) => /resources[\\/]bin[\\/]orca\.exe$/.test(path)) ?? '', /resources[\\/]bin[\\/]orca\.exe$/)
  const mac = { execPath: '/Applications/Orca.app/Contents/MacOS/Orca', resourcesPath: '/Applications/Orca.app/Contents/Resources', platform: 'darwin' }
  assert.match(cliCommand({}, mac, () => true) ?? '', /Resources[\\/]bin[\\/]orca$/)
  // A helper process a few folders below the app still finds the app's resources.
  const helper = { execPath: '/Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper', platform: 'darwin' }
  const found = cliCommand({}, helper, (path) => /Orca\.app[\\/]Contents[\\/]Resources[\\/]bin[\\/]orca$/.test(path))
  assert.match(found ?? '', /Orca\.app[\\/]Contents[\\/]Resources[\\/]bin[\\/]orca$/)
  assert.equal(cliCommand({}, win, () => false), null)
})

test('reads a checklist: done, in progress, and the first open step as current', () => {
  assert.deepEqual(
    stepsIn('Plan:\n- [x] **Scaffold** the folder\n- [ ] Write `worker.ts`\n- [ ] Ship'),
    [
      { text: 'Scaffold the folder', status: 'done', depth: 0 },
      { text: 'Write worker.ts', status: 'current', depth: 0 },
      { text: 'Ship', status: 'todo', depth: 0 }
    ]
  )
  assert.deepEqual(
    stepsIn('1. [x] one\n2. [ ] two\n3. [~] three').map((step) => step.status),
    ['done', 'todo', 'current']
  )
  assert.deepEqual(stepsIn('- [x] one\n- [x] two').map((step) => step.status), ['done', 'done'])
})

test('a single box, a plain list or a checklist shown as code is not a plan', () => {
  assert.deepEqual(stepsIn('- [ ] only one'), [])
  assert.deepEqual(stepsIn('- one\n- two\n- three'), [])
  assert.deepEqual(stepsIn('Write it like this:\n```\n- [x] one\n- [ ] two\n```\nThat is all.'), [])
})

test('takes the newest checklist of the thread, and keeps a plan that scrolled out of view', async () => {
  const entries = [
    { kind: 'message', role: 'assistant', text: '- [ ] old a\n- [ ] old b' },
    { kind: 'message', role: 'assistant', text: '- [x] new a\n- [ ] new b' },
    { kind: 'message', role: 'assistant', text: 'No list in this one.' }
  ]
  // Every checklist in view is reported, oldest first; the newest is the current plan.
  assert.deepEqual(summarize(read(entries)).plans.map((plan) => plan.map((step) => step.text)), [
    ['old a', 'old b'],
    ['new a', 'new b']
  ])
  const plan = [
    { text: 'a', status: 'done' as const, depth: 0 },
    { text: 'b', status: 'current' as const, depth: 0 }
  ]
  let next = history({ steps: plan })
  const cards = createCards({ selected: async () => chat(A, 'Plan'), history: async () => next, now: () => 0 })
  await cards.get(true)
  next = history({ steps: [], limited: true })
  let card = await cards.get(true)
  assert.deepEqual(card.kind === 'thread' && card.steps, plan)
  next = history({ steps: [], limited: false })
  card = await cards.get(true)
  assert.deepEqual(card.kind === 'thread' && card.steps, [])
})

test('an indented box is a side track of the step above it', () => {
  const steps = stepsIn(
    ['- [x] one', '- [ ] two', '  - [x] detour a', '  - [ ] detour b', '      - [ ] deeper', '- [ ] three', '\t- [ ] tabbed'].join('\n')
  )
  assert.deepEqual(
    steps.map((step) => [step.text, step.depth, step.status]),
    [
      ['one', 0, 'done'],
      ['two', 0, 'current'],
      ['detour a', 1, 'done'],
      ['detour b', 1, 'current'],
      ['deeper', 2, 'current'],
      ['three', 0, 'todo'],
      ['tabbed', 1, 'todo']
    ]
  )
  // An explicit mark wins: nothing else is guessed to be current.
  assert.deepEqual(
    stepsIn('- [ ] one\n  - [~] side\n- [ ] two').map((step) => step.status),
    ['todo', 'current', 'todo']
  )
})

test('drafts the next message from where the plan stands', () => {
  const steps = stepsIn('- [x] one\n- [ ] two\n  - [ ] detour\n- [ ] three')
  assert.equal(draftFor(steps, 0), 'About the finished step "one": remind me briefly what was done and how it was checked.')
  assert.match(draftFor(steps, 1) ?? '', /^Let's continue with the step in progress, "two"\. First say/)
  assert.match(draftFor(steps, 2) ?? '', /"detour" \(a side track of "two"\)/)
  assert.equal(draftFor(steps, 3), 'Let\'s move on to "three". Before switching, say in one sentence where "detour" stands.')
  assert.equal(draftFor(steps, 9), null)
  assert.equal(draftFor(stepsIn('- [x] a\n- [x] b'), 1)?.startsWith('About the finished step "b"'), true)
})

test('knows a clipboard tool for each system', () => {
  assert.match(clipboardTools('win32', { SystemRoot: 'C:\\Windows' })[0].file, /System32[\\/]clip\.exe$/)
  assert.equal(clipboardTools('darwin', {})[0].file, '/usr/bin/pbcopy')
  assert.equal(clipboardTools('linux', { WAYLAND_DISPLAY: 'wayland-0' })[0].file, 'wl-copy')
  assert.equal(clipboardTools('linux', {})[0].file, 'xclip')
  assert.equal(clipboardTools('win32', {})[0].encode('é').length, 2)
})

test('reads start and open times of the tabs, and the folder of a local workspace only', () => {
  const timed = parts({
    [local('unifiedTabs')]: [
      { ...chatTab, createdAt: 1000, lastFocusedAt: 5000 },
      { id: `structured-agent-session-${B}`, entityId: B, contentType: 'agent-session', lastFocusedAt: 3000 },
      { id: 'term-1', entityId: 'term-1', contentType: 'terminal', lastFocusedAt: 4000 }
    ]
  })
  const picked = pickSelected(timed)
  assert.equal(picked.kind === 'chat' && picked.startedAt, 1000)
  assert.deepEqual(picked.kind === 'chat' && picked.openedAt, { [A]: 5000, [B]: 3000 })
  // The other chats of the workspace, newest first; a terminal is not one of them.
  assert.deepEqual(picked.kind === 'chat' && picked.neighbours, [
    { sessionId: B, title: 'Untitled thread', agent: null, hostId: null, startedAt: null }
  ])
  assert.equal(localPath('id::E:/work/repo', 'local'), 'E:/work/repo')
  assert.equal(localPath('id::/home/u/repo', null), '/home/u/repo')
  assert.equal(localPath('id::/home/u/repo', 'runtime:host-1'), null)
  assert.equal(localPath('id:://wsl.localhost/Ubuntu/home/u/repo', 'local'), null)
  assert.equal(localPath('no-path-here', 'local'), null)
})

test('shows when you last opened a thread, from before this visit', async () => {
  let selected: Selected = { ...chat(A, 'First'), openedAt: { [A]: 9000, [B]: 4000 } }
  const cards = createCards({ selected: async () => selected, history: async () => history(), now: () => 10_000 })
  // Nothing is known about the thread the plugin starts on: its stamp is this visit.
  let card = await cards.get()
  assert.equal(card.kind === 'thread' && card.lastOpened, null)
  selected = { ...chat(B, 'Second'), openedAt: { [A]: 9000, [B]: 9500 } }
  card = await cards.get()
  assert.equal(card.kind === 'thread' && card.lastOpened, 4000)
  selected = { ...chat(A, 'First'), openedAt: { [A]: 9900, [B]: 9500 } }
  card = await cards.get()
  assert.equal(card.kind === 'thread' && card.lastOpened, 9000)
  await cards.idle()
})

test('adds when the state began and the git changes, and asks git less often', async () => {
  let now = 1_000
  let state = 'done'
  const asked: string[] = []
  const changes = { branch: 'b', base: 'origin/main', files: 1, added: 2, removed: 3, uncommitted: 0 }
  const cards = createCards({
    selected: async () => ({ ...chat(A, 'Git'), workspacePath: '/repo' }),
    history: async () => history({ state }),
    stateSince: async () => (asked.push('since'), 700),
    changes: async (path) => (asked.push(`git ${path}`), changes),
    now: () => now
  })
  let card = await cards.get(true)
  assert.equal(card.kind === 'thread' && card.stateSince, 700)
  assert.deepEqual(card.kind === 'thread' && card.changes, changes)
  assert.deepEqual(asked.sort(), ['git /repo', 'since'])
  // While the agent works Orca's stamp moves all the time, so it is not shown. It was asked for
  // alongside the history this once, because the thread rested at the last look.
  state = 'working'
  now += 5_000
  card = await cards.get(true)
  assert.equal(card.kind === 'thread' && card.stateSince, null)
  assert.deepEqual(card.kind === 'thread' && card.changes, changes)
  assert.deepEqual(asked.slice(2), ['since'])
  now += 15_000
  await cards.get(true)
  assert.deepEqual(asked.slice(3), ['git /repo'])
})

test('a failing git or state lookup leaves the rest of the card alone', async () => {
  const cards = createCards({
    selected: async () => ({ ...chat(A, 'Git'), workspacePath: '/repo' }),
    history: async () => history(),
    stateSince: async () => { throw new Error('no') },
    changes: async () => { throw new Error('no') },
    now: () => 1_000
  })
  const card = await cards.get(true)
  assert.equal(card.kind === 'thread' && card.problem, null)
  assert.equal(card.kind === 'thread' && card.changes, null)
  assert.equal(card.kind === 'thread' && card.lastAssistant, 'hi')
})

test('an error counts only while nothing was asked after it', () => {
  const failed = [
    { kind: 'message', role: 'user', text: 'go' },
    { kind: 'error', text: 'API Error: timed out' },
    { kind: 'tool', name: 'Bash', state: 'completed' }
  ]
  assert.equal(summarize(read(failed)).lastError, 'API Error: timed out')
  assert.equal(summarize(read([...failed, { kind: 'message', role: 'user', text: 'again' }])).lastError, null)
})

test('reads when the state began from the place Orca shows, and nothing from a bad answer', async () => {
  const shown = async () => JSON.stringify({ ok: true, result: { places: [{ updatedAt: 1234 }] } })
  assert.equal(await readStateSince(A, null, shown), 1234)
  assert.equal(await readStateSince(A, null, async () => JSON.stringify({ ok: true, result: { places: [] } })), null)
  assert.equal(await readStateSince(A, null, async () => 'not json'), null)
  const calls: (readonly string[])[] = []
  await readStateSince(A, 'runtime:host-1', async (args) => (calls.push(args), '{}'))
  assert.deepEqual(calls, [['agent', 'show', `orca_session_id:${A}`, '--environment', 'host-1', '--json']])
})

test('reads branch, changes against the main branch and uncommitted files from git answers', async () => {
  assert.deepEqual(parseShortstat(' 3 files changed, 26 insertions(+), 1 deletion(-)\n'), { files: 3, added: 26, removed: 1 })
  assert.deepEqual(parseShortstat(' 1 file changed, 2 deletions(-)'), { files: 1, added: 0, removed: 2 })
  assert.deepEqual(parseShortstat(''), { files: 0, added: 0, removed: 0 })
  const answers: Record<string, string | null> = {
    'symbolic-ref --quiet --short HEAD': 'feature\n',
    'symbolic-ref --quiet --short refs/remotes/origin/HEAD': 'origin/gone\n',
    'rev-parse --verify --quiet origin/gone^{commit}': null,
    'rev-parse --verify --quiet origin/main^{commit}': null,
    'rev-parse --verify --quiet origin/master^{commit}': 'abc\n',
    'diff --shortstat --no-ext-diff --no-textconv --merge-base origin/master': ' 2 files changed, 5 insertions(+)\n',
    'status --porcelain=v1 --untracked-files=normal': ' M a.txt\n?? b.txt\n'
  }
  const run = async (_cwd: string, args: readonly string[]) => answers[args.join(' ')] ?? null
  assert.deepEqual(await readChanges('/repo', run), {
    branch: 'feature',
    base: 'origin/master',
    files: 2,
    added: 5,
    removed: 0,
    uncommitted: 2
  })
  assert.equal(await readChanges('/not-a-repo', async () => null), null)
  // A repository without a commit still has a branch; a detached one shows its commit.
  const unborn = async (_cwd: string, args: readonly string[]) =>
    args.join(' ') === 'symbolic-ref --quiet --short HEAD' ? 'main\n' : args[0] === 'status' ? '?? a.txt\n' : null
  assert.deepEqual(await readChanges('/new', unborn, new Map()), { branch: 'main', base: null, files: 0, added: 0, removed: 0, uncommitted: 1 })
  const detached = async (_cwd: string, args: readonly string[]) => (args.join(' ') === 'rev-parse --short HEAD' ? 'abc1234\n' : null)
  assert.equal((await readChanges('/detached', detached, new Map()))?.branch, 'abc1234')
})

/** A stand-in for the plugin's storage in Orca. */
function fakeStorage(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial }
  return {
    data,
    writes: 0,
    async get(key: string) {
      return data[key] ?? null
    },
    async set(key: string, value: unknown) {
      this.writes++
      data[key] = JSON.parse(JSON.stringify(value))
    }
  }
}

test('a plan that scrolled out of view comes back after the plugin restarts', async () => {
  const storage = fakeStorage()
  const plan = [
    { text: 'a', status: 'done' as const, depth: 0 },
    { text: 'b', status: 'current' as const, depth: 0 }
  ]
  let next = history({ steps: plan })
  const start = () =>
    createCards({
      selected: async () => chat(A, 'Plan'),
      history: async () => next,
      plans: createPlanStore(storage, () => 1),
      now: () => 0
    })
  let cards = start()
  await cards.get(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(storage.writes, 1)
  // The plugin restarts, and the plan is no longer among the entries Orca returns.
  next = history({ steps: [], limited: true })
  cards = start()
  let card = await cards.get(true)
  assert.deepEqual(card.kind === 'thread' && card.steps, plan)
  // Reading the same plan again does not write again.
  assert.equal(storage.writes, 1)
  // When the whole thread is in view and has no checklist, there is no plan: forget it.
  next = history({ steps: [], limited: false })
  card = await cards.get(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(card.kind === 'thread' && card.steps, [])
  assert.deepEqual(storage.data.plans, {})
})

test('the plan store keeps the 50 newest threads, ignores junk and survives a broken storage', async () => {
  let at = 0
  const one = (text: string): Step[] => [
    { text, status: 'todo', depth: 0 },
    { text: `${text} two`, status: 'todo', depth: 0 }
  ]
  const storage = fakeStorage({
    plans: { junk: 'x', bad: { steps: [{ text: 1 }], at: 1 }, [B]: { steps: one('kept'), at: 0 } }
  })
  const store = createPlanStore(storage, () => ++at)
  assert.deepEqual(await store.update('junk', [], true), { steps: [], earlier: [] })
  assert.deepEqual(await store.update('bad', [], true), { steps: [], earlier: [] })
  // The layout 0.2 wrote, one plan per thread, is still read.
  assert.equal((await store.update(B, [], true)).steps[0].text, 'kept')
  for (let i = 0; i < 51; i++) {
    await store.update(`thread-${i}`, [one(`step ${i}`)], false)
  }
  const kept = Object.keys(storage.data.plans as object)
  assert.equal(kept.length, 50)
  assert.equal(kept.includes(B), false)
  assert.equal(kept.includes('thread-0'), false)
  assert.equal(kept.includes('thread-50'), true)
  const broken = createPlanStore({ get: async () => { throw new Error('denied') }, set: async () => { throw new Error('denied') } })
  assert.deepEqual(await broken.update(A, [], true), { steps: [], earlier: [] })
  assert.equal((await broken.update(A, [one('x')], false)).steps[0].text, 'x')
  assert.equal((await broken.update(A, [], true)).steps[0].text, 'x')
})

test('pushes the card as each answer lands: the talk first, without waiting for git', async () => {
  const pushed: string[] = []
  let releaseGit = () => {}
  const git = new Promise<void>((resolve) => (releaseGit = resolve))
  const changes = { branch: 'b', base: 'main', files: 0, added: 0, removed: 0, uncommitted: 0 }
  const cards = createCards({
    selected: async () => ({ ...chat(A, 'Fast'), workspacePath: '/repo' }),
    history: async () => history(),
    stateSince: async () => 700,
    changes: async () => (await git, changes),
    changed: (card) => pushed.push(`${card.loading ? 'loading' : 'read'} since:${card.stateSince} git:${card.changes !== null}`),
    now: () => 1_000
  })
  await cards.get()
  await new Promise((resolve) => setTimeout(resolve, 5))
  // The conversation and the time are in while git is still out.
  assert.deepEqual(pushed, ['read since:null git:false', 'read since:700 git:false'])
  releaseGit()
  await cards.idle()
  assert.equal(pushed[pushed.length - 1], 'read since:700 git:true')
})

test('pushes nothing for a thread that is no longer the one shown', async () => {
  const pushed: string[] = []
  let selected = chat(A, 'First')
  let release = () => {}
  const slow = new Promise<void>((resolve) => (release = resolve))
  const cards = createCards({
    selected: async () => selected,
    history: async (id) => (id === A ? (await slow, history()) : history()),
    changed: (card) => pushed.push(card.sessionId),
    now: () => 1_000
  })
  await cards.get()
  selected = chat(B, 'Second')
  await cards.get()
  release()
  await cards.idle()
  assert.deepEqual([...new Set(pushed)], [B])
})

test('remembers the main branch of a folder, and looks again when it stops answering', async () => {
  const asked: string[] = []
  let diffWorks = true
  const run = async (_cwd: string, args: readonly string[]) => {
    const line = args.join(' ')
    asked.push(line)
    if (line === 'symbolic-ref --quiet --short HEAD') return 'feature\n'
    if (line.includes('refs/remotes/origin/HEAD')) return 'origin/main\n'
    if (line.startsWith('rev-parse --verify')) return 'abc\n'
    if (line.startsWith('diff')) return diffWorks ? ' 1 file changed, 1 insertion(+)\n' : null
    if (line.startsWith('status')) return ''
    return null
  }
  const bases = new Map<string, string>()
  await readChanges('/repo', run, bases)
  await readChanges('/repo', run, bases)
  assert.equal(asked.filter((line) => line.includes('origin/HEAD')).length, 1)
  diffWorks = false
  assert.equal((await readChanges('/repo', run, bases))?.base, null)
  await readChanges('/repo', run, bases)
  assert.equal(asked.filter((line) => line.includes('origin/HEAD')).length, 2)
})

const C = 'cccccccc-1111-4222-8333-444444444444'
const neighbour = (sessionId: string, title: string) => ({ sessionId, title, agent: 'claude', hostId: 'local', startedAt: 1 })

test('reads the most recently opened other threads ahead, so a switch shows at once', async () => {
  let now = 1_000
  const reads: string[] = []
  const gits: string[] = []
  const pushed: string[] = []
  let selected: Selected = { ...chat(A, 'First'), workspacePath: '/repo', neighbours: [neighbour(B, 'Second'), neighbour(C, 'Third')] }
  const cards = createCards({
    selected: async () => selected,
    history: async (id) => (reads.push(id), history({ lastUser: `asked in ${id}` })),
    changes: async (path) => (gits.push(path), { branch: 'b', base: 'main', files: 0, added: 0, removed: 0, uncommitted: 0 }),
    changed: (card) => pushed.push(card.sessionId),
    now: () => now
  })
  // The panel asks again and again; each ask moves the reading ahead on by one thread.
  for (let i = 0; i < 4; i++) {
    await cards.get()
    await cards.idle()
  }
  assert.deepEqual(reads, [A, B, C])
  // Git is asked once for the folder, and nothing is pushed for threads that are not shown.
  assert.deepEqual(gits, ['/repo'])
  assert.deepEqual([...new Set(pushed)], [A])
  // Switching to a thread read ahead: its content and the folder's git numbers are there at once.
  selected = { ...chat(B, 'Second'), workspacePath: '/repo', neighbours: [neighbour(A, 'First'), neighbour(C, 'Third')] }
  const card = await cards.get()
  assert.equal(card.kind === 'thread' && card.loading, false)
  assert.equal(card.kind === 'thread' && card.lastUser, `asked in ${B}`)
  assert.equal(card.kind === 'thread' && card.changes?.branch, 'b')
  // ...and it is read again at once, so the panel can show it fresh.
  await cards.idle()
  assert.deepEqual(reads, [A, B, C, B])
  // After a while the cards read ahead are refreshed, one per ask.
  now += 90_000
  for (let i = 0; i < 4; i++) {
    await cards.get()
    await cards.idle()
  }
  assert.deepEqual(reads.slice(4).sort(), [A, B, C].sort())
})

test('reads ahead at most four threads', async () => {
  const reads = new Set<string>()
  const ids = [1, 2, 3, 4, 5, 6].map((n) => `${n}${B.slice(1)}`)
  const cards = createCards({
    selected: async () => ({ ...chat(A, 'First'), neighbours: ids.map((id) => neighbour(id, id)) }),
    history: async (id) => (reads.add(id), history()),
    now: () => 1_000
  })
  for (let i = 0; i < 10; i++) {
    await cards.get()
    await cards.idle()
  }
  assert.deepEqual([...reads], [A, ...ids.slice(0, 4)])
})

const plan = (...lines: string[]): Step[] =>
  lines.map((line) => ({
    text: line.replace(/^[x~] /, ''),
    status: line.startsWith('x ') ? 'done' : line.startsWith('~ ') ? 'current' : 'todo',
    depth: 0
  }))

test('tells an updated plan from a new one by the steps they share', () => {
  assert.equal(samePlan(plan('x a', '~ b', 'c'), plan('x a', 'x b', '~ c')), true)
  assert.equal(samePlan(plan('a', 'b', 'c', 'd'), plan('A.', 'b', 'e', 'f')), true)
  assert.equal(samePlan(plan('a', 'b', 'c', 'd'), plan('a', 'x', 'y', 'z')), false)
  assert.equal(samePlan(plan('a', 'b'), plan('c', 'd')), false)
  // A plan that grew still is the same plan.
  assert.equal(samePlan(plan('a', 'b'), plan('a', 'b', 'c', 'd', 'e')), true)
})

test('an update replaces the plan, a new plan moves a finished one to earlier plans', () => {
  let plans = mergePlans([], [plan('~ a', 'b')], 10)
  assert.deepEqual(plans, [{ steps: plan('~ a', 'b'), at: 10 }])
  plans = mergePlans(plans, [plan('x a', '~ b')], 20)
  assert.deepEqual(plans, [{ steps: plan('x a', '~ b'), at: 20 }])
  // Seeing the same checklist again changes nothing, not even its date.
  assert.deepEqual(mergePlans(plans, [plan('x a', '~ b')], 30), plans)
  // While the plan has open steps, a checklist in other words is the same plan, rewritten.
  plans = mergePlans(plans, [plan('~ e', 'f')], 35)
  assert.deepEqual(plans, [{ steps: plan('~ e', 'f'), at: 35 }])
  plans = mergePlans(plans, [plan('x e', 'x f')], 38)
  // Once it is finished, a different checklist is a new plan.
  plans = mergePlans(plans, [plan('~ c', 'd')], 40)
  assert.deepEqual(plans.map((known) => known.steps[0].text), ['e', 'c'])
  // Orca still returns both checklists: nothing is doubled, and the order holds.
  plans = mergePlans(plans, [plan('x e', 'x f'), plan('x c', '~ d')], 50)
  assert.deepEqual(plans.map((known) => [known.steps[0].text, known.at]), [['e', 38], ['c', 50]])
  // The agent returns to the first plan: it is the current one again.
  plans = mergePlans(plans, [plan('x e', 'x f', '~ g')], 60)
  assert.deepEqual(plans.map((known) => known.steps[0].text), ['c', 'e'])
})

test('plans saved apart while unfinished are folded into the plan that followed', () => {
  const saved = [
    { steps: plan('x find', 'x report'), at: 1 },
    { steps: plan('x choose', '~ build', 'check'), at: 2 },
    { steps: plan('x build', '~ look', 'publish'), at: 3 }
  ]
  // The finished plan stays an earlier plan; the rewrite of the unfinished one replaces it.
  assert.deepEqual(mergePlans(saved, [], 9), [saved[0], saved[2]])
})

test('keeps the current plan and the five before it', () => {
  let plans = mergePlans([], [], 0)
  for (let i = 0; i < 8; i++) {
    plans = mergePlans(plans, [plan(`x step ${i} a`, `x step ${i} b`)], i)
  }
  assert.deepEqual(plans.map((known) => known.at), [2, 3, 4, 5, 6, 7])
})

test('the card shows earlier plans, newest first, and they survive a restart', async () => {
  const storage = fakeStorage()
  let found: Step[][] = [plan('x one a', 'x one b')]
  let limited = false
  let now = 100
  const start = () =>
    createCards({
      selected: async () => chat(A, 'Plans'),
      history: async () => history({ plans: found, limited }),
      plans: createPlanStore(storage, () => now),
      now: () => now
    })
  let cards = start()
  await cards.get(true)
  now = 200
  found = [plan('x one a', 'x one b'), plan('~ two a', 'two b')]
  let card = await cards.get(true)
  assert.deepEqual(card.kind === 'thread' && card.steps, plan('~ two a', 'two b'))
  assert.deepEqual(card.kind === 'thread' && card.earlier, [{ steps: plan('x one a', 'x one b'), at: 100 }])
  // After a restart, with everything scrolled out of what Orca returns, both are still there.
  cards = start()
  found = []
  limited = true
  card = await cards.get(true)
  assert.deepEqual(card.kind === 'thread' && card.steps, plan('~ two a', 'two b'))
  assert.equal(card.kind === 'thread' && card.earlier.length, 1)
})

test('finds a program on the PATH by its full path, never in the working folder', () => {
  const files = new Set(['C:\\Git\\cmd\\git.exe', 'C:\\tools\\git.bat', '/usr/bin/git'])
  const exists = (path: string) => files.has(path)
  const winEnv = { PATH: '.;relative\\bin;C:\\tools;"C:\\Git\\cmd"', PATHEXT: '.COM;.EXE;.BAT;.CMD' }
  if (process.platform === 'win32') {
    // `.` and relative folders are skipped, and a .bat is not run (it would need a shell).
    assert.equal(findProgram('git', winEnv, 'win32', exists), 'C:\\Git\\cmd\\git.exe')
    assert.equal(findProgram('git', { PATH: '.;C:\\tools' }, 'win32', exists), null)
  } else {
    assert.equal(findProgram('git', { PATH: '.:bin:/usr/bin' }, process.platform, exists), '/usr/bin/git')
    assert.equal(findProgram('git', { PATH: '.:bin' }, process.platform, exists), null)
  }
  assert.equal(findProgram('git', {}, process.platform, exists), null)
})

test('error texts show the home folder as ~ and stay on one short line', () => {
  assert.equal(
    tidy(new Error("ENOENT: no such file, open 'C:\\Users\\someone\\AppData\\Roaming\\orca\\x.json'\n at more"), 'C:\\Users\\someone'),
    "ENOENT: no such file, open '~\\AppData\\Roaming\\orca\\x.json'"
  )
  assert.equal(tidy('failed in c:/users/SOMEONE/work', 'C:\\Users\\someone'), 'failed in ~/work')
  assert.equal(tidy('x'.repeat(500), '/home/u').length, 200)
})

test('a workspace on a network share or in WSL is not a local folder, and a dot is not a profile', () => {
  assert.equal(localPath('id:://server/share/repo', 'local'), null)
  assert.equal(localPath('id::\\\\server\\share\\repo', 'local'), null)
  assert.equal(localPath('id::C:\\work\\repo', 'local'), 'C:\\work\\repo')
})

test('checklists: names keep their underscores, and fences follow Markdown rules', () => {
  assert.equal(stepsIn('- [ ] Edit `__init__.py`\n- [ ] **Ship** it')[0].text, 'Edit __init__.py')
  // A three-backtick block inside a four-backtick block does not end the outer block.
  const nested = ['````markdown', '```', 'code', '```', '- [ ] shown a', '- [ ] shown b', '````', 'No plan here.'].join('\n')
  assert.deepEqual(stepsIn(nested), [])
  // Inline code that starts a line with three backticks is not a fence.
  const inline = ['```npm test``` runs them', '- [x] one', '- [ ] two'].join('\n')
  assert.deepEqual(stepsIn(inline).map((step) => step.status), ['done', 'current'])
  // A tilde fence is not closed by backticks.
  assert.deepEqual(stepsIn(['~~~', '```', '- [ ] a', '- [ ] b', '~~~'].join('\n')), [])
})

test('checklists: a dropped step is closed, and a stale side track is not the current step', () => {
  assert.deepEqual(stepsIn('- [-] dropped\n- [ ] next').map((step) => step.status), ['done', 'current'])
  const stale = stepsIn('- [x] one\n  - [ ] left open under a finished step\n- [ ] two\n  - [ ] detour')
  assert.deepEqual(stale.map((step) => step.status), ['done', 'todo', 'current', 'current'])
})

test('a very long checklist shows the stretch around the step in progress', () => {
  const lines = Array.from({ length: 50 }, (_, i) => `- [${i < 35 ? 'x' : ' '}] step ${i}`)
  const steps = stepsIn(lines.join('\n'))
  assert.equal(steps.length, 30)
  assert.equal(steps.find((step) => step.status === 'current')?.text, 'step 35')
  assert.equal(steps[0].text, 'step 20')
})

test('"last opened" is right after a detour to a tab that is not a chat', async () => {
  let selected: Selected = { ...chat(A, 'First'), openedAt: { [A]: 9000, [B]: 4000 } }
  const cards = createCards({ selected: async () => selected, history: async () => history(), now: () => 10_000 })
  await cards.get()
  selected = { ...chat(B, 'Second'), openedAt: { [A]: 9000, [B]: 9500 } }
  await cards.get()
  selected = { kind: 'other', detail: 'The selected tab is not a chat thread.' }
  await cards.get()
  selected = { ...chat(B, 'Second'), openedAt: { [A]: 9000, [B]: 9900 } }
  const card = await cards.get()
  assert.equal(card.kind === 'thread' && card.lastOpened, 9500)
  await cards.idle()
})

test('a slow git holds nothing up, and one folder is asked by one caller at a time', async () => {
  let now = 1_000
  let reads = 0
  let gits = 0
  let release = () => {}
  const slow = new Promise<void>((resolve) => (release = resolve))
  let selected: Selected = { ...chat(A, 'Busy'), workspacePath: '/repo' }
  const cards = createCards({
    selected: async () => selected,
    history: async () => (reads++, history({ state: 'working' })),
    changes: async () => (gits++, await slow, { branch: 'b', base: 'main', files: 0, added: 0, removed: 0, uncommitted: 0 }),
    now: () => now
  })
  // The forced read answers although git has not.
  let card = await cards.get(true)
  assert.equal(card.kind === 'thread' && card.loading, false)
  assert.equal(card.kind === 'thread' && card.changes, null)
  for (let i = 0; i < 3; i++) {
    now += 4_000
    await cards.get(true)
  }
  assert.equal(reads, 4)
  // Another thread of the same folder does not start a second git.
  selected = { ...chat(B, 'Other'), workspacePath: '/repo' }
  now += 20_000
  await cards.get(true)
  assert.equal(gits, 1)
  release()
  await cards.idle()
  card = await cards.get()
  assert.equal(card.kind === 'thread' && card.changes?.branch, 'b')
})

test('one failed look at Orca state keeps the card; a lasting failure is said', async () => {
  let now = 1_000
  let selected: Selected = chat(A, 'Steady')
  const cards = createCards({ selected: async () => selected, history: async () => history(), now: () => now })
  await cards.get(true)
  selected = { kind: 'unreadable', detail: 'database is locked' }
  now += 400
  let card = await cards.get()
  assert.equal(card.kind === 'thread' && card.title, 'Steady')
  now += 3_000
  card = await cards.get()
  assert.deepEqual(card, { kind: 'none', reason: 'unreadable', detail: 'database is locked' })
})

test('a failed state lookup keeps the time that was known', async () => {
  let fail = false
  let now = 1_000
  const cards = createCards({
    selected: async () => chat(A, 'Done'),
    history: async () => history(),
    stateSince: async () => (fail ? null : 700),
    now: () => now
  })
  await cards.get(true)
  fail = true
  now += 30_000
  const card = await cards.get(true)
  assert.equal(card.kind === 'thread' && card.stateSince, 700)
})

test('a storage that cannot be read is never written over', async () => {
  let readable = false
  const held: Record<string, unknown> = { plans: { [B]: { steps: plan('kept a', 'kept b'), at: 1 } } }
  let writes = 0
  const store = createPlanStore({
    get: async (key) => {
      if (!readable) throw new Error('busy')
      return held[key]
    },
    set: async (key, value) => {
      writes++
      held[key] = JSON.parse(JSON.stringify(value))
    }
  })
  // While storage cannot be read the plan lives in memory and nothing is written.
  assert.deepEqual((await store.update(A, [plan('~ a', 'b')], false)).steps, plan('~ a', 'b'))
  assert.equal(writes, 0)
  // Once it can be read, what it held is still there and the plan from memory joins it.
  readable = true
  assert.deepEqual((await store.update(B, [], true)).steps, plan('kept a', 'kept b'))
  assert.deepEqual((await store.update(A, [plan('x a', '~ b')], false)).steps, plan('x a', '~ b'))
  assert.equal(writes, 1)
  assert.deepEqual(Object.keys(held.plans as object).sort(), [A, B].sort())
})

test('puts the newest answered question on the card, read beside the history', async () => {
  const asks: (string | null)[] = []
  const asked = { state: 'answered' as const, at: 7, items: [{ question: 'Which?', header: null, answer: 'This one' }] }
  const cards = createCards({
    selected: async () => chat(A, 'Plan'),
    history: async () => history(),
    asked: async (id, host) => (asks.push(`${id}@${host}`), asked),
    now: () => 1_000
  })
  await cards.get()
  await cards.idle()
  const card = await cards.get()
  assert.deepEqual(card.kind === 'thread' && card.asked, asked)
  assert.deepEqual(asks, [`${A}@local`])
})

test('a failed answer lookup leaves the rest of the card', async () => {
  const cards = createCards({
    selected: async () => chat(A, 'Plan'),
    history: async () => history({ lastAssistant: 'still here' }),
    asked: async () => {
      throw new Error('database locked')
    },
    now: () => 1_000
  })
  await cards.get()
  await cards.idle()
  const card = await cards.get()
  assert.equal(card.kind === 'thread' && card.asked, null)
  assert.equal(card.kind === 'thread' && card.lastAssistant, 'still here')
  assert.equal(card.kind === 'thread' && card.problem, null)
})
