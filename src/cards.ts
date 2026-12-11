// Keeps the card of the selected thread current. No Orca or Node calls of its own: the worker
// hands in how to find the selected thread and how to read a history, so tests hand in fakes.
import type { History } from './history.ts'
import type { CardState, Changes, ThreadCard } from './protocol.ts'
import type { Selected } from './selected-thread.ts'

export type CardSources = {
  selected(): Promise<Selected>
  history(sessionId: string, hostId: string | null): Promise<History>
  /** When the thread reached its present state; asked only while the agent does not work. */
  stateSince?(sessionId: string, hostId: string | null): Promise<number | null>
  /** The git changes of a workspace folder on this machine. */
  changes?(path: string): Promise<Changes | null>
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
/** How long git numbers stay fresh; git is asked less often than Orca. */
const CHANGES_MS = 15_000

type Entry = {
  card: ThreadCard
  hostId: string | null
  workspacePath: string | null
  readAt: number
  changesAt: number
  reading: Promise<void> | null
}

export function createCards(sources: CardSources): Cards {
  const entries = new Map<string, Entry>()
  /** When each thread was last opened, as seen while another thread was selected. */
  const openedBefore = new Map<string, number>()
  let showing: string | null = null

  function entryFor(selected: Extract<Selected, { kind: 'chat' }>): Entry {
    let entry = entries.get(selected.sessionId)
    if (!entry) {
      entry = {
        hostId: selected.hostId,
        workspacePath: selected.workspacePath,
        changesAt: 0,
        readAt: 0,
        reading: null,
        card: {
          kind: 'thread',
          sessionId: selected.sessionId,
          title: selected.title,
          agent: selected.agent,
          state: null,
          stateSince: null,
          startedAt: selected.startedAt,
          lastOpened: null,
          lastError: null,
          changes: null,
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
    entry.workspacePath = selected.workspacePath
    // Orca stamps a thread when it is opened. The stamp seen while another thread was selected
    // is the visit before this one; the selected thread's own stamp is this visit.
    for (const [id, at] of Object.entries(selected.openedAt)) {
      if (id !== selected.sessionId) {
        openedBefore.set(id, at)
      }
    }
    if (showing !== selected.sessionId) {
      showing = selected.sessionId
      entry.card = { ...entry.card, lastOpened: openedBefore.get(selected.sessionId) ?? null }
    }
    entry.card = {
      ...entry.card,
      title: selected.title,
      agent: selected.agent ?? entry.card.agent,
      startedAt: selected.startedAt ?? entry.card.startedAt
    }
    return entry
  }

  async function extras(entry: Entry, state: string | null): Promise<void> {
    const path = entry.workspacePath
    const changesDue =
      path !== null && (entry.changesAt === 0 || sources.now() - entry.changesAt >= CHANGES_MS)
    const quietly = <T,>(asked: Promise<T> | undefined): Promise<T | null> =>
      asked ? asked.catch(() => null) : Promise.resolve(null)
    const [since, changes] = await Promise.all([
      state === 'working' || state === null
        ? null
        : quietly(sources.stateSince?.(entry.card.sessionId, entry.hostId)),
      changesDue ? quietly(sources.changes?.(path)) : entry.card.changes
    ])
    if (changesDue) {
      entry.changesAt = sources.now()
    }
    entry.card = { ...entry.card, stateSince: since, changes: path === null ? null : changes }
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
          return extras(entry, history.state)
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
        showing = null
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
