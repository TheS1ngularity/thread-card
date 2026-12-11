// The plugin's worker: it answers the panel's `card.get`. It only reads. It finds the selected
// thread in Orca's state file and reads that thread's history with Orca's CLI; it sends nothing
// anywhere and keeps the cards in memory only.
import type { OrcaWorkerApi } from 'orca/worker'
import { createCards } from './cards.ts'
import { readHistory } from './history.ts'
import { readSelected } from './selected-thread.ts'

export default function activate(orca: OrcaWorkerApi): void {
  const cards = createCards({
    selected: () => readSelected(),
    history: (sessionId, hostId) => readHistory(sessionId, hostId),
    now: () => Date.now()
  })
  orca.panels.handle('card.get', (input) => cards.get(input?.force === true))
}
