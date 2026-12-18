// Draws the card as HTML: a status line, the title, and a timeline from what the person last
// asked through each step of the plan to where the work is now. Pure: it takes the card and the
// time, and returns markup. Every text from a thread is escaped before it goes into the markup.
import type { CardState, Changes, EarlierPlan, Step, ThreadCard } from './protocol.ts'

/** The message drafted by the last press on a step, until it is dismissed. */
export type Draft = { sessionId: string; text: string; copied: boolean }

export type ViewOptions = {
  now: number
  /** Why the worker could not be asked, when it could not. */
  failure?: string | null
  draft?: Draft | null
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char])
}

/** "now", "40s", "12m", "3h", "2d": how long ago `at` was, or how long since. */
export function span(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 10) {
    return 'now'
  }
  if (seconds < 60) {
    return `${seconds}s`
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return `${minutes}m`
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 48) {
    return `${hours}h`
  }
  return `${Math.floor(hours / 24)}d`
}

function ago(at: number, now: number): string {
  const value = span(at, now)
  return value === 'now' ? 'just now' : `${value} ago`
}

/** "2 of 4 done", counting the steps of the plan and not its side tracks. */
export function doneCount(steps: readonly Step[]): string {
  const plan = steps.filter((step) => step.depth === 0)
  return `${plan.filter((step) => step.status === 'done').length} of ${plan.length} done`
}

/** One line on what the checkout changed: "3 files, +126 −8 vs origin/main · 2 uncommitted". */
export function changesLine(changes: Changes): string {
  const parts: string[] = []
  if (changes.base !== null) {
    parts.push(
      changes.files === 0
        ? `No changes vs ${changes.base}`
        : `${changes.files} ${changes.files === 1 ? 'file' : 'files'}, +${changes.added} −${changes.removed} vs ${changes.base}`
    )
  }
  if (changes.uncommitted !== null) {
    parts.push(changes.uncommitted === 0 ? 'nothing uncommitted' : `${changes.uncommitted} uncommitted`)
  }
  const line = parts.join(' · ')
  return line.charAt(0).toUpperCase() + line.slice(1)
}

/** Whether the thread waits on the person. */
export function needsYou(thread: ThreadCard): boolean {
  return thread.question !== null || thread.state === 'waiting' || thread.state === 'blocked'
}

type Tone = 'warn' | 'live' | 'ok' | 'idle'

function toneOf(thread: ThreadCard): Tone {
  if (needsYou(thread)) {
    return 'warn'
  }
  if (thread.state === 'working') {
    return 'live'
  }
  return thread.state === 'done' ? 'ok' : 'idle'
}

function badge(thread: ThreadCard, tone: Tone): string {
  const label =
    tone === 'warn'
      ? 'Needs you'
      : tone === 'live'
        ? 'Working'
        : tone === 'ok'
          ? 'Done'
          : thread.loading
            ? 'Reading'
            : (thread.state ?? 'Idle')
  return `<span class="badge ${tone}"><i></i>${esc(label)}</span>`
}

/** "claude · 12m" while it waits, "claude · finished 1m ago", else "claude · started 2h ago". */
function metaLine(thread: ThreadCard, now: number): string {
  const agent = esc(thread.agent ?? 'Agent')
  if (thread.stateSince !== null && needsYou(thread)) {
    return `${agent} · waiting ${span(thread.stateSince, now)}`
  }
  if (thread.stateSince !== null && thread.state === 'done') {
    return `${agent} · finished ${ago(thread.stateSince, now)}`
  }
  return thread.startedAt === null ? agent : `${agent} · started ${ago(thread.startedAt, now)}`
}

const CHECK =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
const BRANCH =
  '<svg class="ic" viewBox="0 0 16 16" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="4.5" cy="12.5" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="11.5" cy="5.5" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5.2v5.6M11.5 7.2c0 2.6-3 2.3-6.2 3.6" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>'
const REFRESH =
  '<button class="icb" data-refresh aria-label="Read this thread again" title="Read this thread again"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>'

/** A small, safe subset of Markdown: paragraphs, bullet and numbered lists, **bold** and `code`. */
export function markdown(source: string): string {
  const inline = (text: string) =>
    esc(text)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  const blocks = source.replace(/\r\n/g, '\n').trim().split(/\n{2,}/)
  return blocks
    .map((block) => {
      const lines = block.split('\n')
      if (lines.every((line) => /^\s*([-*]|\d+[.)])\s+/.test(line))) {
        const ordered = /^\s*\d/.test(lines[0])
        const items = lines.map((line) => `<li>${inline(line.replace(/^\s*([-*]|\d+[.)])\s+/, ''))}</li>`).join('')
        return ordered ? `<ol>${items}</ol>` : `<ul>${items}</ul>`
      }
      const heading = /^#{1,6}\s+(.*)$/.exec(block)
      if (heading && lines.length === 1) {
        return `<p><strong>${inline(heading[1])}</strong></p>`
      }
      return `<p>${lines.map(inline).join('<br>')}</p>`
    })
    .join('')
}

/** Markdown as one line of plain text, for a folded preview. */
export function plain(source: string): string {
  return source
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*([-*]|\d+[.)])\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A row that shows a few lines folded and the whole text when opened. `key` keeps it open across redraws. */
function fold(key: string, label: string, preview: string, body: string, lines = 2): string {
  return `<details class="fold" data-key="${esc(key)}"><summary><span class="ev">${label}</span><span class="clamp" style="--lines:${lines}">${esc(preview)}</span></summary><div class="body">${body}</div></details>`
}

function stepButton(step: Step, plan: string, index: number): string {
  return `<button class="step ${step.status}" data-plan="${plan}" data-index="${index}" title="Copy a message about this step"><span>${esc(step.text)}</span></button>`
}

/** The newest question card once it is settled: each question, and what the person answered. */
function answeredBlock(thread: ThreadCard, now: number): string {
  const asked = thread.asked
  if (!asked || asked.state === 'waiting') {
    return ''
  }
  const when = asked.at === null ? '' : ` · ${ago(asked.at, now)}`
  const label = asked.state === 'answered' ? `Last Question${when}` : `Last Question · closed without an answer${when}`
  const pairs = asked.items
    .map(
      (item) =>
        `<div class="pair"><span class="clamp q" style="--lines:3" title="${esc(item.question)}">${esc(item.question)}</span>${
          item.answer === null ? '' : `<span class="a">${CHECK}<span>${esc(item.answer)}</span></span>`
        }</div>`
    )
    .join('')
  return `<div class="qa ${asked.state}"><span class="lab">${esc(label)}</span>${pairs}</div>`
}

/** What hangs under the step where the work is: the question, the running tool, the last reply. */
function attachment(thread: ThreadCard, tone: Tone, now: number): string {
  const parts: string[] = []
  if (thread.question) {
    const waited = thread.stateSince === null ? '' : ` · ${span(thread.stateSince, now)}`
    parts.push(`<span class="lab">Waiting on your answer${waited}</span><span class="q">${esc(thread.question)}</span>`)
  } else {
    if (tone === 'warn') {
      parts.push('<span class="lab">Waiting on you</span>')
    }
    const answered = answeredBlock(thread, now)
    if (answered) {
      parts.push(answered)
    }
  }
  if (thread.runningTool) {
    parts.push(`<span class="tool"><span class="spin" aria-hidden="true"></span>Running ${esc(thread.runningTool)}</span>`)
  }
  if (thread.lastAssistant) {
    parts.push(fold('agent', 'Agent said', plain(thread.lastAssistant),`<div class="md">${markdown(thread.lastAssistant)}</div>`, thread.question ? 2 : 4))
  }
  if (parts.length === 0) {
    return ''
  }
  const kind = tone === 'warn' ? 'warn' : tone === 'ok' ? 'ok' : 'plain'
  return `<div class="bubble ${kind}">${parts.join('')}</div>`
}

/** The steps of the plan, each with its side tracks set in beneath it, and the live point marked. */
function planNodes(thread: ThreadCard, tone: Tone, now: number): { html: string; attached: boolean } {
  const steps = thread.steps
  const live = steps.map((step) => step.status).lastIndexOf('current')
  const nodes: string[] = []
  let attached = false
  steps.forEach((step, index) => {
    if (step.depth !== 0) {
      return
    }
    let end = index + 1
    while (end < steps.length && steps[end].depth > 0) {
      end++
    }
    const subs = steps
      .slice(index + 1, end)
      .map((sub, offset) => `<li class="d${Math.min(sub.depth, 3)}">${stepButton(sub, 'now', index + 1 + offset)}</li>`)
      .join('')
    const holdsLive = live >= index && live < end
    const node =
      step.status === 'done'
        ? `<span class="nd done">${CHECK}</span>`
        : holdsLive || step.status === 'current'
          ? `<span class="nd live ${tone === 'warn' ? 'warn' : tone === 'live' ? 'pulse' : ''}"></span>`
          : '<span class="nd"></span>'
    const extra = holdsLive ? attachment(thread, tone, now) : ''
    attached ||= holdsLive && extra !== ''
    nodes.push(
      `<li class="${step.status === 'done' ? 'past' : ''}">${node}${stepButton(step, 'now', index)}${subs ? `<ul class="sub">${subs}</ul>` : ''}${extra}</li>`
    )
  })
  return { html: nodes.join(''), attached }
}

/** The last node when nothing in the plan is in progress: how the turn ended, and what was said. */
function endNode(thread: ThreadCard, tone: Tone, now: number): string {
  const extra = attachment(thread, tone, now)
  if (extra === '' && tone !== 'ok') {
    return ''
  }
  const label =
    tone === 'ok' && thread.stateSince !== null
      ? `Finished ${ago(thread.stateSince, now)}`
      : tone === 'ok'
        ? 'Finished'
        : tone === 'live'
          ? 'Working'
          : tone === 'warn'
            ? 'Needs you'
            : 'Last reply'
  const node = `<span class="nd live end ${tone === 'live' ? 'pulse' : tone}"></span>`
  return `<li>${node}<span class="ev">${esc(label)}</span>${extra}</li>`
}

function askedNode(thread: ThreadCard): string {
  if (!thread.lastUser) {
    return ''
  }
  const before =
    thread.earlierUser.length === 0
      ? ''
      : `<span class="ev sub-ev">Before that</span>${thread.earlierUser.map((message) => `<p class="dim">${esc(message)}</p>`).join('')}`
  return `<li class="past"><span class="nd you"></span>${fold('asked', 'You asked', thread.lastUser.replace(/\s+/g, ' '), `<p>${esc(thread.lastUser)}</p>${before}`)}</li>`
}

function earlierPlans(earlier: readonly EarlierPlan[], now: number): string {
  if (earlier.length === 0) {
    return ''
  }
  const plans = earlier
    .map(
      (plan, number) =>
        `<div class="old"><span class="meta">${doneCount(plan.steps)} · ${ago(plan.at, now)}</span><ul class="mini">${plan.steps
          .map(
            (step, index) =>
              `<li class="d${Math.min(step.depth, 3)}"><button class="step ${step.status}" data-plan="${number}" data-index="${index}" title="Copy a message about this step">${step.status === 'done' ? CHECK : '<i></i>'}<span>${esc(step.text)}</span></button></li>`
          )
          .join('')}</ul></div>`
    )
    .join('')
  const label = earlier.length === 1 ? '1 earlier plan' : `${earlier.length} earlier plans`
  return `<details class="more" data-key="earlier"><summary>${label}</summary><div class="olds">${plans}</div></details>`
}

function footer(thread: ThreadCard, now: number): string {
  const chips: string[] = []
  if (thread.changes) {
    chips.push(`<span class="chip">${BRANCH}<b>${esc(thread.changes.branch)}</b></span>`)
    const line = changesLine(thread.changes)
    if (line) {
      chips.push(`<span class="chip">${esc(line)}</span>`)
    }
  }
  const times: string[] = []
  if (thread.startedAt !== null && (needsYou(thread) || thread.state === 'done')) {
    times.push(`Started ${ago(thread.startedAt, now)}`)
  }
  if (thread.lastOpened !== null) {
    times.push(`opened ${ago(thread.lastOpened, now)}`)
  }
  const timeLine = times.length === 0 ? '' : `<span class="meta">${esc(times.join(' · ').replace(/^o/, 'O'))}</span>`
  if (chips.length === 0 && timeLine === '') {
    return ''
  }
  return `<div class="foot">${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}${timeLine}</div>`
}

function callout(tone: 'warn' | 'danger', title: string, text: string): string {
  return `<div class="callout ${tone}"><strong>${esc(title)}</strong><span>${esc(text)}</span></div>`
}

function threadView(thread: ThreadCard, options: ViewOptions): string {
  const { now } = options
  const tone = toneOf(thread)
  const top = thread.steps.filter((step) => step.depth === 0)
  const progress =
    top.length === 0
      ? ''
      : `<div class="row"><div class="segs ${tone}">${top.map((step) => `<i class="${step.status}"></i>`).join('')}</div><span class="meta">${doneCount(thread.steps)}</span></div>`
  const plan = planNodes(thread, tone, now)
  const rail = `${askedNode(thread)}${plan.html}${plan.attached ? '' : endNode(thread, tone, now)}`
  const draft = options.draft && options.draft.sessionId === thread.sessionId ? draftBox(options.draft) : ''
  const nothing =
    !thread.loading && !thread.problem && !thread.lastUser && !thread.lastAssistant && thread.steps.length === 0
      ? '<p class="meta">Nothing has been said in this thread yet.</p>'
      : ''
  return [
    `<header class="row"><div class="lead">${badge(thread, tone)}<span class="meta trunc">${metaLine(thread, now)}</span></div>${REFRESH}</header>`,
    `<h1 class="title" title="${esc(thread.title)}">${esc(thread.title)}</h1>`,
    options.failure ? callout('warn', 'Thread Card is not answering', `This card may be out of date. ${options.failure}`) : '',
    thread.problem ? callout('warn', 'Could not read this thread', thread.problem) : '',
    thread.lastError ? callout('danger', 'Last error', thread.lastError) : '',
    progress,
    thread.loading ? '<div class="skel" aria-label="Reading the thread"><i></i><i></i><i></i></div>' : '',
    rail ? `<ol class="rail">${rail}</ol>` : '',
    nothing,
    draft,
    earlierPlans(thread.earlier, now),
    footer(thread, now)
  ]
    .filter(Boolean)
    .join('')
}

/** The drafted message, with "Copied" in its top right corner, or a word on why it was not. */
function draftBox(draft: Draft): string {
  const mark = draft.copied
    ? `<span class="tick ok">${CHECK}Copied</span>`
    : '<span class="tick warn">Not copied: select it</span>'
  return `<div class="draft ${draft.copied ? 'ok' : 'warn'}"><div class="draft-top"><p class="sel">${esc(draft.text)}</p>${mark}</div><button class="ghost" data-dismiss>Dismiss</button></div>`
}

function empty(title: string, detail: string): string {
  return `<div class="empty"><strong>${esc(title)}</strong><span>${esc(detail)}</span></div>`
}

/** The whole panel for what the worker last answered (null until it answered). */
export function render(state: CardState | null, options: ViewOptions): string {
  if (state === null) {
    return options.failure
      ? empty('Thread Card is not answering', options.failure)
      : '<div class="skel" aria-label="Finding the selected thread"><i></i><i></i><i></i><i></i></div>'
  }
  if (state.kind === 'none' && state.reason === 'remote') {
    return callout('warn', "Can't follow your clicks here", state.detail)
  }
  if (state.kind === 'none') {
    return state.reason === 'unreadable'
      ? empty('Cannot tell which thread is selected', state.detail)
      : empty('No chat thread selected', state.detail)
  }
  return threadView(state, options)
}

/** The card while a thread just switched to is read again: its title, and nothing old. */
export function switching(thread: ThreadCard): ThreadCard {
  return {
    ...thread,
    state: null,
    stateSince: null,
    loading: true,
    question: null,
    asked: null,
    steps: [],
    earlier: [],
    lastUser: null,
    earlierUser: [],
    lastAssistant: null,
    runningTool: null,
    lastError: null,
    problem: null,
    changes: null
  }
}

/** The steps a pressed button stands for: `now` is the current plan, a number an earlier one. */
export function stepsOf(thread: ThreadCard, plan: string): readonly Step[] {
  if (plan === 'now') {
    return thread.steps
  }
  return thread.earlier[Number(plan)]?.steps ?? []
}
