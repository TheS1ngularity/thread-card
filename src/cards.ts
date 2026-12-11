// Keeps the card of the selected thread current. No Orca or Node calls of its own: the worker
// hands in how to find the selected thread and how to read a history, so tests hand in fakes.
import type { History } from './history.ts'
import type { CardState, ThreadCard } from './protocol.ts'
import type { Selected } from './selected-thread.ts'

export type CardSources = {
  selected(): Promise<Selected>
  history(sessionId: string, hostId: string | null): Promise<History>
  now(): number
}

export type Cards = {
  /** The card of the thread selected right now. Answers from memory and reads the history in
   *  the background when it is due; `force` waits for a fresh read. */
  get(force?: boolean): Promise<CardState>
  /** Resolves once no history read is running; for tests. */
  idle(): Promise<void>
}

/** How long a history stays fresh while the agent works, and while it does not. */
const WORKING_MS = 4_000
const RESTING_MS = 20_000
/** Threads whose last card is kept, so switching back shows it at once. */
const REMEMBERED = 24

type Entry = { card: ThreadCard; hostId: string | null; readAt: number; reading: Promise<void> | null }

export function createCards(sources: CardSources): Cards {
  const entries = new Map<string, Entry>()

  function entryFor(selected: Extract<Selected, { kind: 'chat' }>): Entry {
    let entry = entries.get(selected.sessionId)
    if (!entry) {
      entry = {
        hostId: selected.hostId,
        readAt: 0,
        reading: null,
        card: {
          kind: 'thread',
          sessionId: selected.sessionId,
          title: selected.title,
          agent: selected.agent,
          state: null,
          loading: true,
          question: null,
          steps: [],
          lastUser: null,
          earlierUser: [],
          lastAssistant: null,
          runningTool: null,
          readAt: null,
          problem: null
        }
      }
    }
    // Re-insert so the map's order is "least recently shown first".
    entries.delete(selected.sessionId)
    entries.set(selected.sessionId, entry)
    for (const key of entries.keys()) {
      if (entries.size <= REMEMBERED) {
        break
      }
      entries.delete(key)
    }
    entry.hostId = selected.hostId
    entry.card = { ...entry.card, title: selected.title, agent: selected.agent ?? entry.card.agent }
    return entry
  }

  function refresh(entry: Entry): Promise<void> {
    entry.reading ??= sources
      .history(entry.card.sessionId, entry.hostId)
      .then(
        ({ limited, ...history }) => {
          // A plan that has scrolled out of what Orca returns is still the plan: keep it.
          const steps = history.steps.length === 0 && limited ? entry.card.steps : history.steps
          entry.card = {
            ...entry.card,
            ...history,
            steps,
            agent: history.agent ?? entry.card.agent,
            problem: null
          }
        },
        (error: unknown) => {
          entry.card = {
            ...entry.card,
            problem: error instanceof Error ? error.message : String(error)
          }
        }
      )
      .finally(() => {
        entry.readAt = sources.now()
        entry.card = { ...entry.card, loading: false, readAt: entry.readAt }
        entry.reading = null
      })
    return entry.reading
  }

  return {
    async get(force = false) {
      const selected = await sources.selected()
      if (selected.kind !== 'chat') {
        return {
          kind: 'none',
          reason: selected.kind === 'unreadable' ? 'unreadable' : 'not-a-chat',
          detail: selected.detail
        }
      }
      const entry = entryFor(selected)
      const fresh = entry.card.state === 'working' ? WORKING_MS : RESTING_MS
      if (force) {
        // Wait out a read that already runs, then read again so the answer is from now.
        await entry.reading
        await refresh(entry)
      } else if (entry.readAt === 0 || sources.now() - entry.readAt >= fresh) {
        void refresh(entry)
      }
      return entry.card
    },
    async idle() {
      await Promise.all([...entries.values()].map((entry) => entry.reading))
    }
  }
}
