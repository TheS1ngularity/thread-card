// The sidebar panel: one compact card for the chat thread that is selected in Orca.
// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  IconButton,
  List,
  ListItem,
  Markdown,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  Skeleton,
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import { draftFor } from './draft.ts'
import type { CardState, Changes, EarlierPlan, Step, ThreadCard } from './protocol.ts'

/** What the worker last answered; null until it does. */
const card = atom<CardState | null>(null)
/** Why the worker could not be asked, when it could not. */
const failure = atom<string | null>(null)

/** The message drafted by the last press on a step, until it is dismissed. */
const draft = atom<{ sessionId: string; text: string; copied: boolean } | null>(null)

/** How often the panel asks which thread is selected, while it is in view. The answer comes
 *  from the worker's memory, so asking often is cheap; fresh reads are pushed by the worker. */
const ASK_EVERY_MS = 150
const SNIPPET_CHARS = 110

let asking = false

async function ask(force: boolean, signal?: AbortSignal): Promise<void> {
  // The regular asks never pile up. A press on refresh goes out beside them and holds none up.
  if (asking && !force) {
    return
  }
  if (!force) {
    asking = true
  }
  try {
    set(card, await plugin.request('card.get', { force }, { signal }))
    set(failure, null)
  } catch (error) {
    if (!signal?.aborted) {
      set(failure, error instanceof Error ? error.message : String(error))
    }
  } finally {
    if (!force) {
      asking = false
    }
  }
}

/** Runs once before the first render; the returned function runs when the panel closes. */
export function setup(ctx: PanelContext): () => void {
  // The worker posts the card when a read finishes; take it unless another thread is shown by now.
  ctx.subscriptions.push(
    plugin.on('card.changed', (posted) => {
      const shown = read(card)
      if (shown === null || (shown.kind === 'thread' && shown.sessionId === posted.sessionId)) {
        set(card, posted)
      }
    })
  )
  void ask(false, ctx.signal)
  const timer = setInterval(() => {
    if (read(ctx.visible)) {
      void ask(false, ctx.signal)
    }
  }, ASK_EVERY_MS)
  return () => clearInterval(timer)
}

/** The first line or so of a message, for a row that is closed. */
function snippet(value: string): string {
  const line = value.replace(/\s+/g, ' ').trim()
  return line.length <= SNIPPET_CHARS ? line : `${line.slice(0, SNIPPET_CHARS - 1).trimEnd()}…`
}

function stateBadge(thread: ThreadCard) {
  if (needsYou(thread)) {
    return <Badge tone="warning">Needs you</Badge>
  }
  if (thread.state === 'working') {
    return <Badge tone="accent">Working</Badge>
  }
  if (thread.state === 'done') {
    return <Badge tone="success">Done</Badge>
  }
  return <Badge>{thread.loading ? 'Reading' : (thread.state ?? 'Idle')}</Badge>
}

const STEP_MARK: Record<Step['status'], string> = { done: '✓', current: '▸', todo: '○' }

/** A step's line in the list: side tracks are set in under the step they branched from. */
export function stepTitle(step: Step): string {
  // Non-breaking spaces, so the indent survives where ordinary spaces would be collapsed.
  return `${'\u00A0'.repeat(step.depth * 4)}${STEP_MARK[step.status]} ${step.text}`
}

/** Drafts the next message about one step and puts it on the clipboard; nothing is sent. */
async function draftStep(sessionId: string, steps: readonly Step[], index: number): Promise<void> {
  const text = draftFor(steps, index)
  if (text === null) {
    return
  }
  let copied = false
  try {
    copied = (await plugin.request('draft.copy', { text })).copied
  } catch {
    copied = false
  }
  set(draft, { sessionId, text, copied })
}

/** The message drafted in this thread; a draft made in another thread is not shown here. */
function draftNote(sessionId: string) {
  const drafted = read(draft)
  if (drafted === null || drafted.sessionId !== sessionId) {
    return null
  }
  return (
    <Callout
      tone={drafted.copied ? 'accent' : 'warning'}
      title={drafted.copied ? 'Message copied: paste it into the chat' : 'Could not copy: select the message here'}
    >
      <Stack gap="xs">
        <Text size="sm">{drafted.text}</Text>
        <Row justify="end">
          <Button variant="ghost" size="xs" onPress={() => set(draft, null)}>
            Dismiss
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

/** "2 of 4 done", counting the steps of the plan and not its side tracks. */
export function doneCount(steps: readonly Step[]): string {
  const plan = steps.filter((step) => step.depth === 0)
  return `${plan.filter((step) => step.status === 'done').length} of ${plan.length} done`
}

/** The steps as a list; each one is a button of its own, so every press drafts a message. */
function stepList(sessionId: string, steps: readonly Step[], label: string, highlight: number) {
  return (
    <List label={label}>
      {steps.map((step, index) => (
        <ListItem
          title={stepTitle(step)}
          current={index === highlight}
          onPress={() => draftStep(sessionId, steps, index)}
        />
      ))}
    </List>
  )
}

function progressRow(sessionId: string, steps: readonly Step[]) {
  // The innermost step in progress is where the work is; highlight it.
  const current = steps.map((step) => step.status).lastIndexOf('current')
  return (
    <Collapsible title="Progress" description={doneCount(steps)} defaultOpen>
      <Stack gap="xs">
        {stepList(sessionId, steps, 'Steps of the plan', current)}
        <Text muted size="xs">
          Press a step to draft your next message about it.
        </Text>
        {draftNote(sessionId)}
      </Stack>
    </Collapsible>
  )
}

/** The plans the thread worked through before the current one, newest first, folded away. */
function earlierRow(sessionId: string, earlier: readonly EarlierPlan[]) {
  return (
    <Collapsible
      title="Earlier plans"
      description={earlier.length === 1 ? '1 plan' : `${earlier.length} plans`}
    >
      <Stack gap="sm">
        {earlier.map((plan) => (
          <Stack gap="xs">
            <Text muted size="xs">
              {`${doneCount(plan.steps)} · last changed `}
              <RelativeTime at={plan.at} format="short" muted />
            </Text>
            {stepList(sessionId, plan.steps, 'Steps of an earlier plan', -1)}
          </Stack>
        ))}
      </Stack>
    </Collapsible>
  )
}

/** Whether the thread waits on the person. */
function needsYou(thread: ThreadCard): boolean {
  return thread.question !== null || thread.state === 'waiting' || thread.state === 'blocked'
}

/** How long the thread has been in its state, in words; null while it works or when unknown. */
function sincePhrase(thread: ThreadCard) {
  if (thread.stateSince === null) {
    return null
  }
  if (needsYou(thread)) {
    return ['Waiting on you for ', <RelativeTime at={thread.stateSince} format="duration" muted />]
  }
  if (thread.state === 'done') {
    return ['Finished ', <RelativeTime at={thread.stateSince} format="short" muted />]
  }
  return null
}

function startedPhrase(thread: ThreadCard) {
  return thread.startedAt === null
    ? null
    : ['Started ', <RelativeTime at={thread.startedAt} format="short" muted />]
}

/** "claude · Waiting on you for 3h", "claude · Finished 3h ago", else "claude · Started 8h ago". */
function stateLine(thread: ThreadCard) {
  const phrase = sincePhrase(thread) ?? startedPhrase(thread)
  return [thread.agent ?? 'Agent', phrase === null ? null : ' · ', phrase]
}

/** "Started 2d ago · Last opened 20h ago": whatever the first line did not already say. */
function timesLine(thread: ThreadCard) {
  const started = sincePhrase(thread) === null ? null : startedPhrase(thread)
  const opened =
    thread.lastOpened === null
      ? null
      : ['Last opened ', <RelativeTime at={thread.lastOpened} format="short" muted />]
  if (started === null && opened === null) {
    return null
  }
  return (
    <Text muted size="xs">
      {started}
      {started !== null && opened !== null ? ' · ' : null}
      {opened}
    </Text>
  )
}

/** One line on what the checkout changed, in words: "3 files, +126 −8 vs origin/main · 2 uncommitted". */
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

function changesRow(changes: Changes) {
  return (
    <List label="Workspace changes">
      <ListItem icon="branch" title={changes.branch} description={changesLine(changes)} />
    </List>
  )
}

function threadCard(thread: ThreadCard) {
  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="sm">
        <Text weight="semibold" truncate>
          {thread.title}
        </Text>
        {stateBadge(thread)}
      </Row>
      <Row justify="between" align="center" gap="sm">
        <Text muted size="xs">{stateLine(thread)}</Text>
        <IconButton
          icon="refresh"
          label="Read this thread again"
          tooltip="Read this thread again"
          variant="ghost"
          size="xs"
          onPress={() => ask(true)}
        />
      </Row>
      {timesLine(thread)}
      {thread.problem ? (
        <Callout tone="warning" title="Could not read this thread">
          <Text size="sm">{thread.problem}</Text>
        </Callout>
      ) : null}
      {thread.lastError ? (
        <Callout tone="danger" title="Last error" icon="error">
          <Text size="sm">{thread.lastError}</Text>
        </Callout>
      ) : null}
      {thread.question ? (
        <Callout tone="warning" title="Waiting on your answer" icon="flag">
          <Text size="sm">{thread.question}</Text>
        </Callout>
      ) : null}
      {thread.runningTool ? (
        <Row gap="xs" align="center">
          <Spinner label="Working" labelHidden />
          <Text muted size="xs">
            {`Running ${thread.runningTool}`}
          </Text>
        </Row>
      ) : null}
      {thread.loading ? <Skeleton lines={3} label="Reading the thread" /> : null}
      {thread.steps.length > 0 ? progressRow(thread.sessionId, thread.steps) : null}
      {thread.earlier.length > 0 ? earlierRow(thread.sessionId, thread.earlier) : null}
      {thread.changes ? changesRow(thread.changes) : null}
      {thread.lastUser ? (
        <Collapsible title="You last asked" description={snippet(thread.lastUser)}>
          <Stack gap="sm">
            <Text size="sm">{thread.lastUser}</Text>
            {thread.earlierUser.length > 0 ? (
              <Text muted size="xs">
                Before that
              </Text>
            ) : null}
            {thread.earlierUser.map((message) => (
              <Text muted size="sm">
                {message}
              </Text>
            ))}
          </Stack>
        </Collapsible>
      ) : null}
      {thread.lastAssistant ? (
        <Collapsible title="Agent last said" description={snippet(thread.lastAssistant)}>
          <Markdown content={thread.lastAssistant} />
        </Collapsible>
      ) : null}
      {!thread.loading && !thread.problem && !thread.lastUser && !thread.lastAssistant ? (
        <Text muted size="sm">
          Nothing has been said in this thread yet.
        </Text>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const state = read(card)
  const problem = read(failure)
  if (state === null) {
    return problem ? (
      <EmptyState title="Thread Card is not answering" description={problem} icon="warning" />
    ) : (
      <Skeleton lines={4} label="Finding the selected thread" />
    )
  }
  if (state.kind === 'none') {
    return state.reason === 'unreadable' ? (
      <EmptyState title="Cannot tell which thread is selected" description={state.detail} icon="warning" />
    ) : (
      <EmptyState title="No chat thread selected" description={state.detail} icon="agent" />
    )
  }
  return problem ? (
    <Stack gap="sm">
      <Callout tone="warning" title="Thread Card is not answering" icon="warning">
        <Text size="sm">{`This card may be out of date. ${problem}`}</Text>
      </Callout>
      {threadCard(state)}
    </Stack>
  ) : (
    threadCard(state)
  )
}
