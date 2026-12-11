// Made-up cards for tests and for `orca plugin check` scenarios. No real conversation is in here.
import type { CardState, ThreadCard } from './protocol.ts'

const base: ThreadCard = {
  kind: 'thread',
  sessionId: '11111111-2222-4333-8444-555555555555',
  title: 'Add CSV export to the reports page',
  agent: 'claude',
  state: 'done',
  loading: false,
  question: null,
  steps: [
    { text: 'Add the export button to the reports page', status: 'done' },
    { text: 'Write the CSV with the on-screen column order', status: 'done' },
    { text: 'Test an empty report', status: 'current' },
    { text: 'Update the user guide', status: 'todo' }
  ],
  lastUser: 'Looks good. Can you also add a test for an empty report, and keep the column order the same as on screen?',
  earlierUser: [
    'Use the existing download button style, do not add a new one.',
    'Add a CSV export to the reports page. It should include every column the table shows.'
  ],
  lastAssistant:
    'Done. The export now has a test for an empty report.\n\n- Columns follow the on-screen order.\n- An empty report gives a file with only the header row.\n\nAll 42 tests pass. Nothing is committed yet.',
  runningTool: null,
  readAt: 1_750_000_000_000,
  problem: null
}

export const samples = {
  done: base,
  working: {
    ...base,
    state: 'working',
    runningTool: 'Bash',
    lastAssistant: 'I am adding the empty-report test now.'
  },
  question: {
    ...base,
    state: 'waiting',
    question: 'The export can include hidden columns too. Should it, or only the columns on screen?'
  },
  loading: {
    ...base,
    state: null,
    loading: true,
    steps: [],
    lastUser: null,
    earlierUser: [],
    lastAssistant: null,
    readAt: null
  },
  problem: { ...base, problem: 'The Orca CLI printed nothing.' },
  noSteps: { ...base, steps: [] },
  allDone: { ...base, steps: base.steps.map((step) => ({ ...step, status: 'done' })) },
  notAChat: { kind: 'none', reason: 'not-a-chat', detail: 'The selected tab is not a chat thread.' },
  unreadable: {
    kind: 'none',
    reason: 'unreadable',
    detail: "Orca's state could not be read: no such table: profile_state_document_parts"
  }
} satisfies Record<string, CardState>
