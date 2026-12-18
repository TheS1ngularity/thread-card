// Made-up cards for tests and for `orca plugin check` scenarios. No real conversation is in here.
import type { CardState, ThreadCard } from './protocol.ts'

const base: ThreadCard = {
  kind: 'thread',
  sessionId: '11111111-2222-4333-8444-555555555555',
  title: 'Add CSV export to the reports page',
  agent: 'claude',
  state: 'done',
  stateSince: 1_750_000_000_000 - 3 * 3_600_000,
  startedAt: 1_750_000_000_000 - 26 * 3_600_000,
  lastOpened: 1_750_000_000_000 - 20 * 3_600_000,
  lastError: null,
  changes: { branch: 'reports-csv-export', base: 'origin/main', files: 3, added: 126, removed: 8, uncommitted: 2 },
  loading: false,
  question: null,
  asked: null,
  steps: [
    { text: 'Add the export button to the reports page', status: 'done', depth: 0 },
    { text: 'Write the CSV with the on-screen column order', status: 'done', depth: 0 },
    { text: 'Test an empty report', status: 'current', depth: 0 },
    { text: 'Update the user guide', status: 'todo', depth: 0 }
  ],
  earlier: [],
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
    stateSince: null,
    runningTool: 'Bash',
    lastAssistant: 'I am adding the empty-report test now.'
  },
  question: {
    ...base,
    state: 'waiting',
    question: 'The export can include hidden columns too. Should it, or only the columns on screen?'
  },
  failed: {
    ...base,
    lastError: 'API Error: the request timed out after 3 attempts.',
    changes: { branch: 'main', base: null, files: 0, added: 0, removed: 0, uncommitted: 0 }
  },
  loading: {
    ...base,
    state: null,
    stateSince: null,
    lastOpened: null,
    changes: null,
    loading: true,
    steps: [],
    lastUser: null,
    earlierUser: [],
    lastAssistant: null,
    readAt: null
  },
  answered: {
    ...base,
    asked: {
      state: 'answered',
      at: 1_750_000_000_000 - 4 * 60_000,
      items: [
        {
          question: 'The export can include hidden columns too. Should it, or only the columns on screen?',
          header: 'Columns',
          answer: 'Only on-screen columns (Recommended)'
        },
        { question: 'Which date format should the export use?', header: 'Dates', answer: 'Day first, like the page' }
      ]
    }
  },
  dismissed: {
    ...base,
    asked: {
      state: 'dismissed',
      at: 1_750_000_000_000 - 60 * 60_000,
      items: [{ question: 'Commit the export now?', header: 'Commit', answer: null }]
    }
  },
  problem: { ...base, problem: 'The Orca CLI printed nothing.' },
  noSteps: { ...base, steps: [] },
  earlierPlans: {
    ...base,
    earlier: [
      {
        at: 1_750_000_000_000 - 5 * 3_600_000,
        steps: [
          { text: 'Find where the reports table gets its columns', status: 'done', depth: 0 },
          { text: 'Decide between CSV and spreadsheet export', status: 'done', depth: 0 },
          { text: 'Ask which date format the export should use', status: 'todo', depth: 0 }
        ]
      },
      {
        at: 1_750_000_000_000 - 23 * 3_600_000,
        steps: [
          { text: 'Reproduce the slow reports page', status: 'done', depth: 0 },
          { text: 'Add an index for the date filter', status: 'done', depth: 0 }
        ]
      }
    ]
  },
  sideTrack: {
    ...base,
    state: 'working',
    steps: [
      { text: 'Add the export button to the reports page', status: 'done', depth: 0 },
      { text: 'Write the CSV with the on-screen column order', status: 'current', depth: 0 },
      { text: 'Fix the date format the export exposed', status: 'done', depth: 1 },
      { text: 'Check why totals differ from the screen', status: 'current', depth: 1 },
      { text: 'Rounding in the totals query', status: 'todo', depth: 2 },
      { text: 'Test an empty report', status: 'todo', depth: 0 },
      { text: 'Update the user guide', status: 'todo', depth: 0 }
    ]
  },
  allDone: { ...base, steps: base.steps.map((step) => ({ ...step, status: 'done' })) },
  notAChat: { kind: 'none', reason: 'not-a-chat', detail: 'The selected tab is not a chat thread.' },
  unreadable: {
    kind: 'none',
    reason: 'unreadable',
    detail: "Orca's state could not be read: no such table: profile_state_document_parts"
  }
} satisfies Record<string, CardState>
