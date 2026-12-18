// `orca plugin test .` runs this in Node. Made-up question records only; the database test
// builds a small copy of Orca's two tables in a temporary folder.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { askedFrom, readAsked } from './answers.ts'

const card = (resolution?: unknown) => ({
  itemId: 'orca:claude-prompt%3Aabc%3Adef',
  body: {
    kind: 'question',
    questions: [
      {
        id: 'q1',
        question: 'Commit and push the note?',
        header: 'Note',
        options: [
          { id: 'q1:choice-1', label: 'Commit + push (Recommended)' },
          { id: 'q1:choice-2', label: 'Leave it' }
        ]
      },
      { id: 'q2', question: 'Which parts?', header: null, options: [{ id: 'q2:a', label: 'A' }, { id: 'q2:b', label: 'B' }] }
    ],
    ...(resolution === undefined ? {} : { resolution })
  }
})

test('an answered card gives each question with the options picked and any text typed', () => {
  const asked = askedFrom(
    card({
      state: 'resolved',
      resolvedAt: 1_000,
      answers: [
        { questionId: 'q1', optionIds: ['q1:choice-1'] },
        { questionId: 'q2', optionIds: ['q2:a', 'q2:b'], other: '  and C  ' }
      ]
    }),
    'resolved'
  )
  assert.deepEqual(asked, {
    state: 'answered',
    at: 1_000,
    items: [
      { question: 'Commit and push the note?', header: 'Note', answer: 'Commit + push (Recommended)' },
      { question: 'Which parts?', header: null, answer: 'A, B, and C' }
    ]
  })
})

test('text typed under "Other" is the answer when no option was picked', () => {
  const asked = askedFrom(
    card({ state: 'resolved', answers: [{ questionId: 'q1', optionIds: [], other: 'Only the newest one' }] }),
    'resolved'
  )
  assert.equal(asked?.items[0].answer, 'Only the newest one')
  assert.equal(asked?.items[1].answer, null)
  assert.equal(asked?.at, null)
})

test('a closed card is dismissed, an open one waits', () => {
  assert.equal(askedFrom(card({ state: 'cancelled', resolvedAt: 5 }), 'cancelled')?.state, 'dismissed')
  assert.equal(askedFrom(card(), 'pending')?.state, 'waiting')
  assert.equal(askedFrom(card(), 'cancelled')?.state, 'dismissed')
})

test('anything not shaped like a question card gives null', () => {
  assert.equal(askedFrom(null, null), null)
  assert.equal(askedFrom({ body: { kind: 'question' } }, 'resolved'), null)
  assert.equal(askedFrom({ body: { questions: [{ id: 'q1' }] } }, 'resolved'), null)
  assert.equal(askedFrom('text', 'resolved'), null)
})

test("reads the newest question of the chat's present history from the database", async () => {
  const sqlite = await import('node:sqlite')
  const dir = mkdtempSync(join(tmpdir(), 'thread-card-'))
  try {
    const db = new sqlite.DatabaseSync(join(dir, 'agent-session-domain.db'))
    db.exec(`CREATE TABLE journal_chat_state (session_id TEXT PRIMARY KEY, epoch TEXT);
      CREATE TABLE journal_items (session_id TEXT, epoch TEXT, item_id TEXT, ordinal INTEGER, hidden INTEGER,
        kind TEXT, lifecycle_state TEXT, payload_json TEXT, PRIMARY KEY(session_id, epoch, item_id));`)
    db.prepare('INSERT INTO journal_chat_state VALUES (?, ?)').run('chat-1', 'now')
    const add = db.prepare('INSERT INTO journal_items VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    const resolved = (answer: string) =>
      JSON.stringify(card({ state: 'resolved', answers: [{ questionId: 'q1', optionIds: [], other: answer }] }))
    add.run('chat-1', 'now', 'a', 1, 0, 'question', 'resolved', resolved('older'))
    add.run('chat-1', 'now', 'b', 2, 0, 'question', 'resolved', resolved('newest'))
    add.run('chat-1', 'now', 'c', 3, 1, 'question', 'resolved', resolved('hidden'))
    add.run('chat-1', 'now', 'd', 4, 0, 'tool-call', 'completed', '{}')
    add.run('chat-1', 'old', 'e', 9, 0, 'question', 'resolved', resolved('an earlier epoch'))
    add.run('chat-2', 'now', 'f', 9, 0, 'question', 'resolved', resolved('another chat'))
    db.close()
    assert.equal((await readAsked('chat-1', 'local', dir))?.items[0].answer, 'newest')
    assert.equal((await readAsked('chat-1', null, dir))?.items[0].answer, 'newest')
    assert.equal(await readAsked('chat-1', 'runtime:host-1', dir), null, 'a paired Orca keeps its own chats')
    assert.equal(await readAsked('chat-3', 'local', dir), null, 'a chat that never asked')
    assert.equal(await readAsked('chat-1', 'local', join(dir, 'missing')), null, 'no database')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
