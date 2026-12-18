// The plugin's worker. For `card.get` it only reads: it finds the selected thread in Orca's state
// file, reads that thread's history with Orca's CLI, and its newest question card and answers
// from Orca's chat database. The cards live in memory; only each
// thread's plan is saved, in the plugin's own storage, so it survives a restart. For
// `draft.copy` it puts a drafted message on the clipboard. It never sends anything to an agent.
import type { OrcaWorkerApi } from 'orca/worker'
import { readAsked } from './answers.ts'
import { createCards } from './cards.ts'
import { copyText } from './clipboard.ts'
import { readChanges } from './git.ts'
import { readHistory, readStateSince } from './history.ts'
import { createPlanStore } from './plans.ts'
import { readSelected } from './selected-thread.ts'

/** Longest drafted message the worker will copy. */
const DRAFT_CHARS = 4_000

export default function activate(orca: OrcaWorkerApi): void {
  const cards = createCards({
    selected: () => readSelected(),
    history: (sessionId, hostId) => readHistory(sessionId, hostId),
    stateSince: (sessionId, hostId) => readStateSince(sessionId, hostId),
    asked: (sessionId, hostId) => readAsked(sessionId, hostId),
    changes: (path) => readChanges(path),
    plans: createPlanStore(orca.storage),
    changed: (card) => {
      try {
        orca.panels.post('card.changed', card)
      } catch {
        // The panel asks again by itself; a refused post only costs a moment.
      }
    },
    now: () => Date.now()
  })
  orca.panels.handle('card.get', (input) => cards.get(input?.force === true))
  orca.panels.handle('draft.copy', async (input) => {
    const text = typeof input?.text === 'string' ? input.text.slice(0, DRAFT_CHARS) : ''
    return { copied: text !== '' && (await copyText(text)) }
  })
}
