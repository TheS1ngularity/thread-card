// The plugin's worker. For `card.get` it only reads: it finds the selected thread in Orca's state
// file and reads that thread's history with Orca's CLI, and keeps the cards in memory only. For
// `draft.copy` it puts a drafted message on the clipboard. It never sends anything to an agent.
import type { OrcaWorkerApi } from 'orca/worker'
import { createCards } from './cards.ts'
import { copyText } from './clipboard.ts'
import { readChanges } from './git.ts'
import { readHistory, readStateSince } from './history.ts'
import { readSelected } from './selected-thread.ts'

/** Longest drafted message the worker will copy. */
const DRAFT_CHARS = 4_000

export default function activate(orca: OrcaWorkerApi): void {
  const cards = createCards({
    selected: () => readSelected(),
    history: (sessionId, hostId) => readHistory(sessionId, hostId),
    stateSince: (sessionId, hostId) => readStateSince(sessionId, hostId),
    changes: (path) => readChanges(path),
    now: () => Date.now()
  })
  orca.panels.handle('card.get', (input) => cards.get(input?.force === true))
  orca.panels.handle('draft.copy', async (input) => {
    const text = typeof input?.text === 'string' ? input.text.slice(0, DRAFT_CHARS) : ''
    return { copied: text !== '' && (await copyText(text)) }
  })
}
