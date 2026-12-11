// The sidebar panel: one compact card for the chat thread that is selected in Orca.
// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Callout,
  Collapsible,
  EmptyState,
  IconButton,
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
import type { CardState, Step, ThreadCard } from './protocol.ts'

/** What the worker last answered; null until it does. */
const card = atom<CardState | null>(null)
/** Why the worker could not be asked, when it could not. */
const failure = atom<string | null>(null)

/** How often the panel asks which thread is selected, while it is in view. */
const ASK_EVERY_MS = 1_000
const SNIPPET_CHARS = 110

let asking = false

async function ask(force: boolean, signal?: AbortSignal): Promise<void> {
  if (asking && !force) {
    return
  }
  asking = true
  try {
    set(card, await plugin.request('card.get', { force }, { signal }))
    set(failure, null)
  } catch (error) {
    if (!signal?.aborted) {
      set(failure, error instanceof Error ? error.message : String(error))
    }
  } finally {
    asking = false
  }
}

/** Runs once before the first render; the returned function runs when the panel closes. */
export function setup(ctx: PanelContext): () => void {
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
  if (thread.question || thread.state === 'waiting' || thread.state === 'blocked') {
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

function stepRow(step: Step) {
  return (
    <Row gap="xs" align="start">
      <Text size="sm" tone={step.status === 'current' ? 'accent' : 'neutral'} muted={step.status !== 'current'}>
        {STEP_MARK[step.status]}
      </Text>
      <Text
        size="sm"
        muted={step.status !== 'current'}
        weight={step.status === 'current' ? 'medium' : 'regular'}
      >
        {step.text}
      </Text>
    </Row>
  )
}

function stepsRow(steps: readonly Step[]) {
  const done = steps.filter((step) => step.status === 'done').length
  return (
    <Collapsible title="Steps" description={`${done} of ${steps.length} done`} defaultOpen>
      <Stack gap="xs">{steps.map(stepRow)}</Stack>
    </Collapsible>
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
        <Text muted size="xs">
          {thread.agent ?? 'Agent'}
          {thread.readAt === null ? '' : ' · read '}
          {thread.readAt === null ? null : <RelativeTime at={thread.readAt} muted />}
        </Text>
        <IconButton
          icon="refresh"
          label="Read this thread again"
          tooltip="Read this thread again"
          variant="ghost"
          size="xs"
          onPress={() => ask(true)}
        />
      </Row>
      {thread.problem ? (
        <Callout tone="warning" title="Could not read this thread">
          <Text size="sm">{thread.problem}</Text>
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
      {thread.steps.length > 0 ? stepsRow(thread.steps) : null}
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
  return threadCard(state)
}
