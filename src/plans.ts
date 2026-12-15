// Remembers each thread's plans in the plugin's own storage: the current one, so a plan that
// has scrolled out of the history Orca returns is still there after the plugin restarts, and
// the few before it. Only steps are kept: their text, state and depth.
import type { EarlierPlan, Step } from './protocol.ts'

/** The part of Orca's plugin storage this needs; `orca.storage` fits. */
export type PlanStorage = {
  get(key: string): Promise<unknown>
  set(key: string, value: never): Promise<void>
}

/** A thread's plans as the card shows them. */
export type Plans = { steps: Step[]; earlier: EarlierPlan[] }

export type PlanStore = {
  /**
   * Takes the checklists found in what Orca returned for a thread, oldest first, and answers
   * the thread's plans. `limited` says the thread has more history than was returned, so a
   * plan that is not among them may only have scrolled out. Never rejects.
   */
  update(sessionId: string, found: readonly Step[][], limited: boolean): Promise<Plans>
}

/** A plan with the moment it was last seen to change. */
type Dated = { steps: Step[]; at: number }
/** The plans of one thread, oldest first; the last one is the current plan. */
type Saved = Record<string, { plans: Dated[]; at: number }>

const KEY = 'plans'
/** Threads whose plans are kept; the ones changed longest ago go first. */
const KEPT = 50
/** Earlier plans kept per thread, besides the current one. */
const EARLIER_KEPT = 5
const STATUSES = new Set(['done', 'current', 'todo'])
const NO_PLANS: Plans = { steps: [], earlier: [] }

function isStep(value: unknown): value is Step {
  const step = value as Partial<Step> | null
  return (
    typeof step === 'object' &&
    step !== null &&
    typeof step.text === 'string' &&
    Number.isInteger(step.depth) &&
    (step.depth as number) >= 0 &&
    (step.depth as number) <= 8 &&
    STATUSES.has(step.status as string)
  )
}

function isDated(value: unknown): value is Dated {
  const { steps, at } = (value ?? {}) as { steps?: unknown; at?: unknown }
  return Array.isArray(steps) && steps.length > 0 && steps.every(isStep) && typeof at === 'number'
}

/** What storage holds, with anything that is not a plan dropped. Reads the 0.2 layout too. */
function valid(stored: unknown): Saved {
  const saved: Saved = {}
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
    return saved
  }
  for (const [id, entry] of Object.entries(stored as Record<string, unknown>)) {
    const { plans } = (entry ?? {}) as { plans?: unknown }
    // 0.2 kept one plan per thread, as `{ steps, at }`.
    const dated = Array.isArray(plans) ? plans.filter(isDated) : isDated(entry) ? [entry] : []
    if (dated.length > 0) {
      saved[id] = { plans: dated, at: Math.max(...dated.map((plan) => plan.at)) }
    }
  }
  return saved
}

function words(step: Step): string {
  return step.text.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?:;,]+$/, '').trim()
}

/**
 * Whether two checklists are the same plan at different moments: at least half of the shorter
 * one's steps appear in the other. An agent that rewords most of its steps reads as a new plan.
 */
export function samePlan(a: readonly Step[], b: readonly Step[]): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  const known = new Set(long.map(words))
  const shared = short.filter((step) => known.has(words(step))).length
  return short.length > 0 && shared * 2 >= short.length
}

/** Whether every step of a plan, side tracks included, is ticked or dropped. */
export function finished(steps: readonly Step[]): boolean {
  return steps.every((step) => step.status === 'done')
}

/**
 * The known plans with each unfinished plan folded into the one after it: a plan the agent
 * rewrote before finishing it is that plan, updated. Plans saved before 0.4 kept such rewrites
 * apart, so they are folded when read.
 */
function folded(known: readonly Dated[]): Dated[] {
  const plans: Dated[] = []
  for (const plan of known) {
    if (plans.length > 0 && !finished(plans[plans.length - 1].steps)) {
      plans[plans.length - 1] = { ...plan }
    } else {
      plans.push({ ...plan })
    }
  }
  return plans
}

/**
 * Works the checklists found in a thread, oldest first, into the plans already known for it:
 * a checklist that is a known plan replaces that plan; while the current plan has open steps,
 * any other checklist is that plan rewritten and replaces it too; only after the current plan
 * is finished is a different checklist a new plan. The newest checklist found becomes the
 * current plan. Returns the plans oldest first.
 */
export function mergePlans(known: readonly Dated[], found: readonly Step[][], now: number): Dated[] {
  const plans = folded(known)
  found.forEach((steps, index) => {
    // Search from the newest: the plan an agent updates is most often the latest one.
    let at = -1
    for (let i = plans.length - 1; i >= 0 && at < 0; i--) {
      if (samePlan(plans[i].steps, steps)) {
        at = i
      }
    }
    // A checklist that shares little with an unfinished plan is that plan, reworded.
    if (at < 0 && plans.length > 0 && !finished(plans[plans.length - 1].steps)) {
      at = plans.length - 1
    }
    const changed = at < 0 || JSON.stringify(plans[at].steps) !== JSON.stringify(steps)
    const plan = { steps: [...steps], at: changed ? now : plans[at].at }
    if (at < 0) {
      plans.push(plan)
    } else if (index === found.length - 1) {
      // The newest checklist is what the agent works on now, also when it is an older plan.
      plans.splice(at, 1)
      plans.push(plan)
    } else {
      plans[at] = plan
    }
  })
  return plans.slice(-(EARLIER_KEPT + 1))
}

function shown(plans: readonly Dated[]): Plans {
  if (plans.length === 0) {
    return NO_PLANS
  }
  return {
    steps: plans[plans.length - 1].steps,
    earlier: plans.slice(0, -1).reverse()
  }
}

export function createPlanStore(storage: PlanStorage, now: () => number = Date.now): PlanStore {
  /** What storage held, read once and then kept in step with every change. */
  let loaded: Saved | null = null
  let loading: Promise<void> | null = null
  /** Plans held in memory while storage cannot be read. They are never written over what
   *  storage holds: they join it once it can be read. */
  let unsaved: Saved = {}

  async function all(): Promise<{ threads: Saved; canWrite: boolean }> {
    if (loaded === null) {
      loading ??= storage
        .get(KEY)
        .then(
          (stored) => {
            loaded = { ...valid(stored), ...unsaved }
            unsaved = {}
          },
          () => undefined
        )
        .finally(() => {
          loading = null
        })
      await loading
    }
    return loaded === null ? { threads: unsaved, canWrite: false } : { threads: loaded, canWrite: true }
  }

  return {
    async update(sessionId, found, limited) {
      const { threads, canWrite } = await all()
      const before = threads[sessionId]?.plans ?? []
      // With the whole thread in view and no checklist in it, the thread has no plan.
      const after = found.length === 0 && !limited ? [] : mergePlans(before, found, now())
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        if (after.length === 0) {
          delete threads[sessionId]
        } else {
          threads[sessionId] = { plans: after, at: now() }
        }
        const oldestFirst = Object.entries(threads).sort(([, a], [, b]) => a.at - b.at)
        for (const [id] of oldestFirst.slice(0, Math.max(0, oldestFirst.length - KEPT))) {
          delete threads[id]
        }
        if (canWrite) {
          try {
            await storage.set(KEY, threads as never)
          } catch {
            // Without storage the plans still live in memory until the plugin restarts.
          }
        }
      }
      return shown(after)
    }
  }
}

/** A store that lives in memory only, for when the plugin has no storage. */
export function createMemoryPlanStore(now: () => number = Date.now): PlanStore {
  let held: unknown = null
  return createPlanStore(
    {
      get: async () => held,
      set: async (_key, value) => {
        held = value
      }
    },
    now
  )
}
