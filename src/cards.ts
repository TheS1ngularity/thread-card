// Keeps the card of the selected thread current. No Orca or Node calls of its own: the worker
// hands in how to find the selected thread and how to read a history, so tests hand in fakes.
import type { History } from './history.ts'
import { createMemoryPlanStore, type PlanStore } from './plans.ts'
import type { Asked, CardState, Changes, ThreadCard } from './protocol.ts'
import type { Neighbour, Selected } from './selected-thread.ts'

export type CardSources = {
  selected(): Promise<Selected>
  history(sessionId: string, hostId: string | null): Promise<History>
  /** When the thread reached its present state; asked only while the agent does not work. */
  stateSince?(sessionId: string, hostId: string | null): Promise<number | null>
  /** The thread's newest question card and its answers, when it can be read. */
  asked?(sessionId: string, hostId: string | null): Promise<Asked | null>
  /** The git changes of a workspace folder on this machine. */
  changes?(path: string): Promise<Changes | null>
  /** Where plans are kept across restarts of the plugin; in memory only when left out. */
  plans?: PlanStore
  /** Called when the shown card changed in the background, so the panel need not ask for it. */
  changed?(card: ThreadCard): void
  now(): number
}

export type Cards = {
  /** The card of the thread selected right now. Answers from memory and reads the history in
   *  the background when it is due; `force` waits for a fresh read. */
  get(force?: boolean): Promise<CardState>
  /** Resolves once no read is running, reads ahead and git included; for tests. */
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
/** How long the last card stays up while Orca's state cannot be read. */
const UNREADABLE_GRACE_MS = 3_000

type Entry = {
  card: ThreadCard
  hostId: string | null
  workspacePath: string | null
  readAt: number
  reading: Promise<void> | null
}

export function createCards(sources: CardSources): Cards {
  const entries = new Map<string, Entry>()
  const planStore = sources.plans ?? createMemoryPlanStore(sources.now)
  /** When each thread was last opened, as seen while another thread was selected. */
  const openedBefore = new Map<string, number>()
  let showing: string | null = null
  /** The git numbers of each workspace folder: every thread of a workspace shares them, and
   *  git is asked by one caller at a time per folder. `at` is null until it has answered. */
  const gitByPath = new Map<
    string,
    { at: number | null; changes: Changes | null; asking: Promise<void> | null }
  >()
  /** The thread shown last, with the stamp Orca gave its latest opening. */
  let lastShown: { sessionId: string; openedAt: number | null } | null = null
  /** When Orca's state was last read without trouble. */
  let lastGoodAt: number | null = null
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
          asked: null,
          steps: [],
          earlier: [],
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

  const quietly = <T,>(asked: Promise<T> | undefined): Promise<T | null> =>
    asked ? asked.catch(() => null) : Promise.resolve(null)

  /** The selection moves off the thread shown: its latest opening becomes "last opened". */
  function leave(): void {
    if (lastShown && lastShown.openedAt !== null) {
      openedBefore.set(lastShown.sessionId, lastShown.openedAt)
    }
    lastShown = null
    showing = null
  }

  /**
   * Asks git for a folder's numbers when they are due, without anyone waiting for it: git can be
   * slow, and the conversation must not wait. The answer goes to every remembered thread of
   * the folder.
   */
  function askGit(path: string): void {
    const known = gitByPath.get(path) ?? { at: null, changes: null, asking: null }
    gitByPath.set(path, known)
    if (known.asking || (known.at !== null && sources.now() - known.at < CHANGES_MS)) {
      return
    }
    known.asking = quietly(sources.changes?.(path)).then((changes) => {
      known.at = sources.now()
      known.changes = changes
      known.asking = null
      for (const entry of entries.values()) {
        if (entry.workspacePath === path) {
          entry.card = { ...entry.card, changes }
        }
      }
      const shown = showing === null ? undefined : entries.get(showing)
      if (shown && shown.workspacePath === path) {
        publish(shown)
      }
    })
  }

  function entryFor(selected: Extract<Selected, { kind: 'chat' }>): Entry {
    const entry = ensure(selected, selected.workspacePath)
    if (showing !== selected.sessionId) {
      leave()
    }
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
    lastShown = {
      sessionId: selected.sessionId,
      openedAt: selected.openedAt[selected.sessionId] ?? null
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
  function readAhead(neighbours: readonly Neighbour[], workspacePath: string | null, selectedId: string | null): void {
    if (readingAhead) {
      return
    }
    const due = neighbours.slice(0, AHEAD_COUNT).find((neighbour) => {
      const known = entries.get(neighbour.sessionId)
      return !known || (known.reading === null && sources.now() - known.readAt >= AHEAD_MS)
    })
    if (!due) {
      return
    }
    const entry = ensure(due, workspacePath)
    // Keep the selected thread the most recent one, so reading ahead never pushes it out.
    const shown = selectedId === null ? undefined : entries.get(selectedId)
    if (shown && selectedId !== null) {
      entries.delete(selectedId)
      entries.set(selectedId, shown)
    }
    readingAhead = true
    void refresh(entry, true).finally(() => {
      readingAhead = false
    })
  }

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
    // conversation shows as soon as Orca has answered. Git is asked on the side and never
    // waited for. A read ahead leaves git alone: the shown thread keeps those numbers fresh.
    const since = () => quietly(sources.stateSince?.(sessionId, entry.hostId))
    // Unless the agent was working at the last look, the thread most likely rests: ask already.
    const sinceAsked = entry.card.state === 'working' ? null : since()
    entry.card = { ...entry.card, changes: path === null ? null : (gitByPath.get(path)?.changes ?? null) }
    if (!ahead && path !== null) {
      askGit(path)
    }
    // Asked beside the history, and never waited on alone: it is a quick local read.
    const askedFor = quietly(sources.asked?.(sessionId, entry.hostId))
    try {
      const { limited, plans, ...history } = await sources.history(sessionId, entry.hostId)
      // The store works the checklists found into what it knows of the thread: a plan that has
      // scrolled out of what Orca returns is still the plan, and a plan that was replaced by a
      // new one is kept as an earlier plan.
      const { steps, earlier } = await planStore.update(sessionId, plans, limited)
      entry.card = {
        ...entry.card,
        ...history,
        steps,
        earlier,
        asked: await askedFor,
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
      // Wait first, then copy the card: git may have updated it in the meantime. A lookup
      // that failed leaves the time that was known.
      const stateSince = (await (sinceAsked ?? since())) ?? entry.card.stateSince
      entry.card = { ...entry.card, stateSince }
      publish(entry)
    }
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
      if (selected.kind === 'remote') {
        lastGoodAt = sources.now()
        leave()
        return {
          kind: 'none',
          reason: 'remote',
          detail: `"${selected.workspace}" runs on another machine, and Orca does not tell this one which chat you have open there.`
        }
      }
      if (selected.kind === 'unreadable') {
        // One failed look at Orca's state is not news: keep showing the card for a moment.
        const shown = showing === null ? undefined : entries.get(showing)
        if (shown && lastGoodAt !== null && sources.now() - lastGoodAt < UNREADABLE_GRACE_MS) {
          return shown.card
        }
      } else {
        lastGoodAt = sources.now()
      }
      if (selected.kind !== 'chat') {
        leave()
        return {
          kind: 'none',
          reason: selected.kind === 'unreadable' ? 'unreadable' : 'not-a-chat',
          detail: selected.detail
        }
      }
      // A thread just switched to is read again at once: what was read ahead may be old.
      const switched = showing !== selected.sessionId
      const entry = entryFor(selected)
      const fresh = entry.card.state === 'working' ? WORKING_MS : RESTING_MS
      if (force) {
        // Wait out a read that already runs, then read again so the answer is from now.
        await entry.reading
        await refresh(entry)
      } else if (switched || entry.readAt === 0 || sources.now() - entry.readAt >= fresh) {
        void refresh(entry)
      }
      readAhead(selected.neighbours, selected.workspacePath, selected.sessionId)
      return entry.card
    },
    async idle() {
      const running = (): (Promise<void> | null)[] => [
        ...[...entries.values()].map((entry) => entry.reading),
        ...[...gitByPath.values()].map((known) => known.asking)
      ]
      while (running().some((promise) => promise !== null)) {
        await Promise.all(running())
      }
    }
  }
}
