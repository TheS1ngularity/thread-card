// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.

/** One step of the plan the agent wrote down as a checklist. */
export type Step = { text: string; status: 'done' | 'current' | 'todo' }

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
  /** True until the thread's history has been read once. */
  loading: boolean
  /** A question the agent asked that has no answer yet. */
  question: string | null
  /** The newest checklist the agent wrote in a reply; empty when it wrote none. */
  steps: Step[]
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
  /** `not-a-chat`: nothing, a terminal or a file is selected. `unreadable`: Orca's state could not be read. */
  reason: 'not-a-chat' | 'unreadable'
  detail: string
}

export type CardState = ThreadCard | NoCard

declare module 'orca' {
  interface PluginRequests {
    /** The card of the selected thread. `force` reads its history again before answering. */
    'card.get': { input: { force?: boolean }; output: CardState }
  }
}
