// The card logic with made-up sources: no Orca, no files, no CLI.
import { assert, test } from 'orca/testing'
import { createCards } from './cards.ts'
import { clipboardTools } from './clipboard.ts'
import { draftFor } from './draft.ts'
import { parseShortstat, readChanges } from './git.ts'
import { cliCommand, readHistory, readStateSince, stepsIn, summarize, type History } from './history.ts'
import { localPath, pickSelected, userDataDir, type Selected } from './selected-thread.ts'

const A = '11111111-2222-4333-8444-555555555555'
const B = '66666666-7777-4888-9999-aaaaaaaaaaaa'
const chat = (sessionId: string, title: string): Selected => ({
  kind: 'chat',
  sessionId,
  title,
  agent: 'claude',
  hostId: 'local',
  workspacePath: null,
  startedAt: 500,
  openedAt: {}
})
const history = (over: Partial<History> = {}): History => ({
  limited: false,
  lastError: null,
  steps: [],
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
  assert.deepEqual(reads, [A, B])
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
    openedAt: {}
  })
  const renamed = parts({ [local('unifiedTabs')]: [{ ...chatTab, customLabel: 'Mine' }] })
  assert.equal((pickSelected(renamed) as { title: string }).title, 'Mine')
})

test('finds the selected chat of a workspace that runs on a paired Orca', () => {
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
  assert.deepEqual(pickSelected(remote), {
    kind: 'chat',
    sessionId: B,
    title: 'Far away',
    agent: null,
    hostId: HOST,
    workspacePath: null,
    startedAt: null,
    openedAt: {}
  })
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
    steps: [],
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

test('finds the CLI that ships with the Orca app before trying the PATH', () => {
  const win = { execPath: 'C:\\Apps\\orca\\Orca.exe', platform: 'win32' }
  assert.equal(cliCommand({ ORCA_CLI_COMMAND: 'X:\\orca.exe' }, win, () => true), 'X:\\orca.exe')
  assert.match(cliCommand({}, win, (path) => /resources[\\/]bin[\\/]orca\.exe$/.test(path)), /resources[\\/]bin[\\/]orca\.exe$/)
  const mac = { execPath: '/Applications/Orca.app/Contents/MacOS/Orca', resourcesPath: '/Applications/Orca.app/Contents/Resources', platform: 'darwin' }
  assert.match(cliCommand({}, mac, () => true), /Resources[\\/]bin[\\/]orca$/)
  assert.equal(cliCommand({}, win, () => false), 'orca')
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
  assert.deepEqual(summarize(read(entries)).steps, [
    { text: 'new a', status: 'done', depth: 0 },
    { text: 'new b', status: 'current', depth: 0 }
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
  // While the agent works Orca's stamp moves all the time, so it is not asked for or shown.
  state = 'working'
  now += 5_000
  card = await cards.get(true)
  assert.equal(card.kind === 'thread' && card.stateSince, null)
  assert.deepEqual(card.kind === 'thread' && card.changes, changes)
  assert.equal(asked.length, 2)
  now += 15_000
  await cards.get(true)
  assert.deepEqual(asked.slice(2), ['git /repo'])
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
    'rev-parse --abbrev-ref HEAD': 'feature\n',
    'symbolic-ref --quiet --short refs/remotes/origin/HEAD': null,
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
})
