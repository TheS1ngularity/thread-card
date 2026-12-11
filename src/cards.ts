// Keeps the card of the selected thread current. No Orca or Node calls of its own: the worker
// hands in how to find the selected thread and how to read a history, so tests hand in fakes.
import type { History } from './history.ts'
import type { PlanStore } from './plans.ts'
import type { CardState, Changes, ThreadCard } from './protocol.ts'
import type { Neighbour, Selected } from './selected-thread.ts'

export type CardSources = {
  selected(): Promise<Selected>
  history(sessionId: string, hostId: string | null): Promise<History>
  /** When the thread reached its present state; asked only while the agent does not work. */
  stateSince?(sessionId: string, hostId: string | null): Promise<number | null>
  /** The git changes of a workspace folder on this machine. */
  changes?(path: string): Promise<Changes | null>
  /** Where plans are kept across restarts of the plugin. */
  plans?: PlanStore
  /** Called when the shown card changed in the background, so the panel need not ask for it. */
  changed?(card: ThreadCard): void
  now(): number
}

export type Cards = {
  /** The card of the thread selected right now. Answers from memory and reads the history in
   *  the background when it is due; `force` waits for a fresh read. */
  get(force?: boolean): Promise<CardState>
  /** Resolves once no read is running, reads ahead included; for tests. */
  idle(): Promise<void>
}

/** How long a history stays fresh while the agent works, and while it does not. */
const WORKING_MS = 4_000
const RESTING_MS = 20_000
/** Threads whose last card is kept, so switching back shows it at once. */
const REMEMBERED = 24
/** How long git numbers stay fresh; git is asked less often than Orca. */
const CHANGES_MS = 15_000
/** Reading ahead: this many of the workspace's most recently opened other threads are kept
 *  ready, one read at a time, and read again when their card is older than this. */
const AHEAD_COUNT = 4
const AHEAD_MS = 90_000

type Entry = {
  card: ThreadCard
  hostId: string | null
  workspacePath: string | null
  readAt: number
  reading: Promise<void> | null
}

export function createCards(sources: CardSources): Cards {
  const entries = new Map<string, Entry>()
  /** When each thread was last opened, as seen while another thread was selected. */
  const openedBefore = new Map<string, number>()
  let showing: string | null = null
  /** The git numbers of each workspace folder: every thread of a workspace shares them. */
  const gitByPath = new Map<string, { at: number; changes: Changes | null }>()
  let readingAhead = false

  /** The remembered entry of a thread, made when it is new, and marked as the most recent. */
  function ensure(selected: Neighbour, workspacePath: string | null): Entry {
    let entry = entries.get(selected.sessionId)
    if (!entry) {
      entry = {
        hostId: selected.hostId,
        workspacePath,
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
    entry.workspacePath = workspacePath
    entry.card = {
      ...entry.card,
      title: selected.title,
      agent: selected.agent ?? entry.card.agent,
      startedAt: selected.startedAt ?? entry.card.startedAt
    }
    return entry
  }

  function entryFor(selected: Extract<Selected, { kind: 'chat' }>): Entry {
    const entry = ensure(selected, selected.workspacePath)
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
    // A thread read ahead has no git numbers of its own: show what is known for its folder.
    const known = selected.workspacePath === null ? undefined : gitByPath.get(selected.workspacePath)
    if (known && entry.card.changes !== known.changes) {
      entry.card = { ...entry.card, changes: known.changes }
    }
    return entry
  }

  /**
   * Keeps the workspace's most recently opened other threads ready, so a switch to one of them
   * shows its card at once. One read at a time, started only after the selected thread's own.
   */
  function readAhead(selected: Extract<Selected, { kind: 'chat' }>): void {
    if (readingAhead) {
      return
    }
    const due = selected.neighbours.slice(0, AHEAD_COUNT).find((neighbour) => {
      const known = entries.get(neighbour.sessionId)
      return !known || (known.reading === null && sources.now() - known.readAt >= AHEAD_MS)
    })
    if (!due) {
      return
    }
    const entry = ensure(due, selected.workspacePath)
    // Keep the selected thread the most recent one, so reading ahead never pushes it out.
    const shown = entries.get(selected.sessionId)
    if (shown) {
      entries.delete(selected.sessionId)
      entries.set(selected.sessionId, shown)
    }
    readingAhead = true
    void refresh(entry, true).finally(() => {
      readingAhead = false
    })
  }

  const quietly = <T,>(asked: Promise<T> | undefined): Promise<T | null> =>
    asked ? asked.catch(() => null) : Promise.resolve(null)

  /** Tells the panel about a card that changed in the background, while it is the one shown. */
  function publish(entry: Entry): void {
    if (showing === entry.card.sessionId) {
      sources.changed?.(entry.card)
    }
  }

  async function read(entry: Entry, ahead: boolean): Promise<void> {
    const { sessionId } = entry.card
    const path = entry.workspacePath
    // Everything is asked for at once; the card is published as each answer lands, so the
    // conversation shows as soon as Orca has answered and never waits for git.
    const since = () => quietly(sources.stateSince?.(sessionId, entry.hostId))
    // Unless the agent was working at the last look, the thread most likely rests: ask already.
    const sinceAsked = entry.card.state === 'working' ? null : since()
    const known = path === null ? undefined : gitByPath.get(path)
    // A read ahead leaves git alone: the shown thread of the workspace keeps those numbers fresh.
    const gitDue = !ahead && path !== null && (!known || sources.now() - known.at >= CHANGES_MS)
    entry.card = { ...entry.card, changes: known?.changes ?? null }
    const git = gitDue
      ? quietly(sources.changes?.(path)).then((changes) => {
          gitByPath.set(path, { at: sources.now(), changes })
          entry.card = { ...entry.card, changes }
          publish(entry)
        })
      : null
    try {
      const { limited, ...history } = await sources.history(sessionId, entry.hostId)
      // A plan that has scrolled out of what Orca returns is still the plan: keep the one in
      // memory, or after a restart the one that was saved. Otherwise what Orca returned is
      // the truth, and it is saved (an empty plan forgets the thread).
      const scrolledOut = history.steps.length === 0 && limited
      let steps = history.steps
      if (!scrolledOut) {
        void sources.plans?.save(sessionId, steps)
      } else if (entry.card.steps.length > 0) {
        steps = entry.card.steps
      } else {
        steps = (await sources.plans?.load(sessionId)) ?? []
      }
      entry.card = {
        ...entry.card,
        ...history,
        steps,
        agent: history.agent ?? entry.card.agent,
        problem: null
      }
    } catch (error) {
      entry.card = { ...entry.card, problem: error instanceof Error ? error.message : String(error) }
    }
    entry.readAt = sources.now()
    const resting = entry.card.state !== 'working' && entry.card.state !== null
    // While the agent works, Orca's stamp moves with every step, so it is not shown.
    entry.card = {
      ...entry.card,
      loading: false,
      readAt: entry.readAt,
      stateSince: resting ? entry.card.stateSince : null
    }
    publish(entry)
    if (resting) {
      // Wait first, then copy the card: git may have updated it in the meantime.
      const stateSince = await (sinceAsked ?? since())
      entry.card = { ...entry.card, stateSince }
      publish(entry)
    }
    await git
  }

  function refresh(entry: Entry, ahead = false): Promise<void> {
    entry.reading ??= read(entry, ahead).finally(() => {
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
      readAhead(selected)
      return entry.card
    },
    async idle() {
      while ([...entries.values()].some((entry) => entry.reading !== null)) {
        await Promise.all([...entries.values()].map((entry) => entry.reading))
      }
    }
  }
}
