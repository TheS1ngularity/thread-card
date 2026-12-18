// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.

/**
 * One step of the plan the agent wrote down as a checklist. `depth` is 0 for a step of the plan
 * and 1 or more for a side track that hangs under the step before it.
 */
export type Step = { text: string; status: 'done' | 'current' | 'todo'; depth: number }

/** A plan the thread worked through before its current one. */
export type EarlierPlan = {
  steps: Step[]
  /** When the plugin last saw this plan change (ms since the epoch). */
  at: number
}

/**
 * The newest question card the agent showed, with what the person answered. Read from Orca's own
 * chat store, so only for chats on this machine.
 */
export type Asked = {
  /** `answered`, `dismissed` (closed without an answer), or `waiting` (no answer yet). */
  state: 'answered' | 'dismissed' | 'waiting'
  /** Each question of the card, in order. `answer` is the options picked and any text typed. */
  items: { question: string; header: string | null; answer: string | null }[]
  /** When it was answered or dismissed (ms since the epoch); null while it waits or when unknown. */
  at: number | null
}

/** What the workspace's git checkout has changed. */
export type Changes = {
  branch: string
  /** The branch the numbers compare against, such as `origin/main`; null when none was found. */
  base: string | null
  files: number
  added: number
  removed: number
  /** Files changed or new and not committed; null when git could not say. */
  uncommitted: number | null
}

/**
 * What Orca's id of a chat looks like. Most are a UUID; a thread Orca took over from an agent's
 * own records is named after it (`claude_62df…_9880`). Letters, digits, `_` and `-` only, because
 * the id is handed to the Orca CLI as part of an argument.
 */
export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/

/** What the panel shows for the chat thread that is selected in Orca. */
export type ThreadCard = {
  kind: 'thread'
  /** Orca's own id of the chat (its `orca_session_id`). */
  sessionId: string
  title: string
  /** The agent's kind as Orca names it, such as `claude` or `codex`. */
  agent: string | null
  /** Orca's state for the latest turn: `working`, `waiting`, `blocked`, `done`, or null. */
  state: string | null
  /** When the thread reached this state (ms since the epoch); null while it works or when unknown. */
  stateSince: number | null
  /** When the thread was started. */
  startedAt: number | null
  /** When the person last had this thread open before this visit; null when not known. */
  lastOpened: number | null
  /** The newest error of the latest turn, when it had one. */
  lastError: string | null
  /** The workspace's git changes; null for a workspace on another machine or without git. */
  changes: Changes | null
  /** True until the thread's history has been read once. */
  loading: boolean
  /** A question the agent asked that has no answer yet. */
  question: string | null
  /** The newest question card and its answers; null when there is none or it cannot be read. */
  asked: Asked | null
  /** The newest checklist the agent wrote in a reply; empty when it wrote none. */
  steps: Step[]
  /** The plans before that one, newest first. */
  earlier: EarlierPlan[]
  /** The newest message the person sent. */
  lastUser: string | null
  /** Up to three messages the person sent before that, newest first. */
  earlierUser: string[]
  /** The newest reply of the agent, as Markdown. */
  lastAssistant: string | null
  /** The tool the agent is running now, while it works. */
  runningTool: string | null
  /** When the history was last read (ms since the epoch). */
  readAt: number | null
  /** Why the history could not be read; the rest is then the last known content. */
  problem: string | null
}

/** Shown when there is no chat thread to describe. */
export type NoCard = {
  kind: 'none'
  /** `not-a-chat`: nothing, a terminal or a file is selected. `unreadable`: Orca's state could not be read.
   *  `remote`: a workspace on a paired Orca, whose open chat Orca keeps on that machine only. */
  reason: 'not-a-chat' | 'unreadable' | 'remote'
  detail: string
}

export type CardState = ThreadCard | NoCard

declare module 'orca' {
  interface PluginPanelEvents {
    /** The card of the selected thread, posted when a read finished in the background. */
    'card.changed': ThreadCard
  }
  interface PluginRequests {
    /** The card of the selected thread. `force` reads its history again before answering. */
    'card.get': { input: { force?: boolean }; output: CardState }
    /** Copies a drafted message to the clipboard, for the person to paste and send themselves. */
    'draft.copy': { input: { text: string }; output: { copied: boolean } }
  }
}
