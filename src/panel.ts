// The sidebar panel's script. It asks the worker for the selected thread's card, draws it with
// view.ts, and turns a press on a step into a drafted message on the clipboard. Nothing is sent.
import { draftFor } from './draft.ts'
import type { CardState } from './protocol.ts'
import { render, stepsOf, switching, type Draft } from './view.ts'

/** How often the panel asks which thread is selected while it is in view. The answer comes from
 *  the worker's memory, so asking often is cheap; fresh reads are pushed by the worker. */
const ASK_EVERY_MS = 150
/** Redraw at least this often, so "12m ago" keeps up. */
const TICK_MS = 15_000
/** After a switch, the longest the panel waits for a fresh read before showing what it has. */
const SWITCH_WAIT_MS = 4_000

const root = document.getElementById('root') as HTMLElement

let card: CardState | null = null
let failure: string | null = null
let draft: Draft | null = null
let drawn = ''
/** The thread just switched to, until a card read after the switch arrives. */
let pending: { sessionId: string; since: number } | null = null
/** The folded rows the person opened, by key, so a redraw keeps them open. */
const open = new Set<string>()
let asking = false

/** Takes a card from the worker, noting a switch to another thread. */
function take(next: CardState): void {
  if (next.kind === 'thread') {
    if (card?.kind !== 'thread' || card.sessionId !== next.sessionId) {
      open.clear()
      pending = { sessionId: next.sessionId, since: Date.now() }
    }
    if (pending && pending.sessionId === next.sessionId && next.readAt !== null && next.readAt >= pending.since) {
      pending = null
    }
  } else {
    pending = null
  }
  card = next
}

function draw(): void {
  const now = Date.now()
  if (pending && now - pending.since >= SWITCH_WAIT_MS) {
    pending = null
  }
  const shown = pending && card?.kind === 'thread' ? switching(card) : card
  const html = render(shown, { now, failure, draft })
  if (html === drawn) {
    return
  }
  drawn = html
  root.innerHTML = html
  for (const details of Array.from(root.querySelectorAll<HTMLDetailsElement>('details[data-key]'))) {
    details.open = open.has(details.dataset.key ?? '')
  }
}

async function ask(force: boolean): Promise<void> {
  // The regular asks never pile up. A press on refresh goes out beside them and holds none up.
  if (asking && !force) {
    return
  }
  if (!force) {
    asking = true
  }
  try {
    take(await orca.plugin.request('card.get', { force }))
    failure = null
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  } finally {
    if (!force) {
      asking = false
    }
  }
  draw()
}

/** Drafts the next message about one step and puts it on the clipboard; nothing is sent. */
async function draftStep(plan: string, index: number): Promise<void> {
  if (card?.kind !== 'thread') {
    return
  }
  const sessionId = card.sessionId
  const text = draftFor(stepsOf(card, plan), index)
  if (text === null) {
    return
  }
  let copied = false
  try {
    copied = (await orca.plugin.request('draft.copy', { text })).copied
  } catch {
    copied = false
  }
  draft = { sessionId, text, copied }
  draw()
  // The box sits under the timeline; bring it into view when the card scrolls.
  root.querySelector('.draft')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

root.addEventListener('click', (event) => {
  const target = event.target as Element
  const step = target.closest<HTMLElement>('[data-plan][data-index]')
  if (step) {
    void draftStep(step.dataset.plan ?? 'now', Number(step.dataset.index))
    return
  }
  if (target.closest('[data-refresh]')) {
    void ask(true)
    return
  }
  if (target.closest('[data-dismiss]')) {
    draft = null
    draw()
  }
})

// `toggle` does not bubble; listen on the way down.
root.addEventListener(
  'toggle',
  (event) => {
    const details = event.target as HTMLDetailsElement
    const key = details.dataset?.key
    if (key) {
      if (details.open) {
        open.add(key)
      } else {
        open.delete(key)
      }
    }
  },
  true
)

orca.plugin.on('card.changed', (posted) => {
  // Take a card the worker posts, unless another thread is shown by now.
  if (card === null || (card.kind === 'thread' && card.sessionId === posted.sessionId)) {
    take(posted)
    draw()
  }
})

draw()
void ask(false)
setInterval(() => {
  if (document.visibilityState === 'visible') {
    void ask(false)
  }
}, ASK_EVERY_MS)
setInterval(draw, TICK_MS)
