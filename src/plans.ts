// Remembers each thread's plan in the plugin's own storage, so a plan that has scrolled out of
// the history Orca returns is still there after the plugin restarts. Only the steps are kept:
// their text, state and depth, for the most recently planned threads.
import type { Step } from './protocol.ts'

/** The part of Orca's plugin storage this needs; `orca.storage` fits. */
export type PlanStorage = {
  get(key: string): Promise<unknown>
  set(key: string, value: never): Promise<void>
}

export type PlanStore = {
  /** The plan last saved for a thread, or null. Never rejects. */
  load(sessionId: string): Promise<Step[] | null>
  /** Saves a thread's plan; an empty plan forgets the thread. Never rejects. */
  save(sessionId: string, steps: readonly Step[]): Promise<void>
}

type Saved = Record<string, { steps: Step[]; at: number }>

const KEY = 'plans'
/** Threads whose plan is kept; the ones saved longest ago go first. */
const KEPT = 50
const STATUSES = new Set(['done', 'current', 'todo'])

function isStep(value: unknown): value is Step {
  const step = value as Partial<Step> | null
  return (
    typeof step === 'object' &&
    step !== null &&
    typeof step.text === 'string' &&
    typeof step.depth === 'number' &&
    STATUSES.has(step.status as string)
  )
}

/** What storage holds, with anything that is not a plan dropped. */
function valid(stored: unknown): Saved {
  const saved: Saved = {}
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
    return saved
  }
  for (const [id, entry] of Object.entries(stored as Record<string, unknown>)) {
    const { steps, at } = (entry ?? {}) as { steps?: unknown; at?: unknown }
    if (Array.isArray(steps) && steps.length > 0 && steps.every(isStep) && typeof at === 'number') {
      saved[id] = { steps, at }
    }
  }
  return saved
}

export function createPlanStore(storage: PlanStorage, now: () => number = Date.now): PlanStore {
  /** Read once, then kept in step with every save. */
  let saved: Promise<Saved> | null = null
  const all = (): Promise<Saved> => (saved ??= storage.get(KEY).then(valid, () => ({})))

  return {
    async load(sessionId) {
      return (await all())[sessionId]?.steps ?? null
    },
    async save(sessionId, steps) {
      const plans = await all()
      const before = JSON.stringify(plans[sessionId]?.steps ?? [])
      if (before === JSON.stringify(steps)) {
        return
      }
      if (steps.length === 0) {
        delete plans[sessionId]
      } else {
        plans[sessionId] = { steps: [...steps], at: now() }
      }
      const oldestFirst = Object.entries(plans).sort(([, a], [, b]) => a.at - b.at)
      for (const [id] of oldestFirst.slice(0, Math.max(0, oldestFirst.length - KEPT))) {
        delete plans[id]
      }
      try {
        await storage.set(KEY, plans as never)
      } catch {
        // Without storage the plan still lives in memory until the plugin restarts.
      }
    }
  }
}
