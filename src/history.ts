// Reads a chat thread's recent history with Orca's own CLI (`orca agent read`) and boils it
// down to what the card shows. Reading never starts or changes the agent.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { tidy } from './programs.ts'
import type { Step } from './protocol.ts'

export type History = {
  /** True when the thread has more entries than the read returned. */
  limited: boolean
  /** The newest error of the latest turn, when it had one. */
  lastError: string | null
  /** Every checklist the agent wrote in what Orca returned, oldest first. */
  plans: Step[][]
  agent: string | null
  state: string | null
  question: string | null
  lastUser: string | null
  earlierUser: string[]
  lastAssistant: string | null
  runningTool: string | null
}

/** Runs the Orca CLI with these arguments and resolves with what it printed. */
export type CliRunner = (args: readonly string[]) => Promise<string>

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A paired Orca server's host id; the part after the colon is what `--environment` takes. */
const PAIRED_HOST = /^runtime:([\w-]{1,64})$/
/** The newest entries Orca returns in one read; its own maximum. */
const ENTRY_LIMIT = 100
const MESSAGE_CHARS = 4000
const EARLIER_CHARS = 400
const EARLIER_COUNT = 3
const STEP_CHARS = 160
const ERROR_CHARS = 600
const STEP_COUNT = 30
/** A Markdown task-list line: `- [ ] todo`, `- [x] done`, `1. [~] in progress`, `- [-] dropped`. */
const TASK = /^(\s*)(?:[-*+]|\d+[.)])\s+\[([ xX~>/-])\]\s+(\S.*)$/
/** Side tracks deeper than this are shown at this depth. */
const MAX_DEPTH = 3
/** A line that opens or closes a code fence: three or more backticks or tildes. */
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/** Cuts long text at a character limit, marking the cut. */
export function clip(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1).trimEnd()}…`
}

/** Tracks whether the lines of a message are inside a code fence, by Markdown's rules. */
function fenceTracker(): (line: string) => boolean {
  let open: { mark: string; length: number } | null = null
  return (line) => {
    const fence = FENCE.exec(line)
    if (!fence) {
      return open !== null
    }
    const [mark, length, rest] = [fence[1][0], fence[1].length, fence[2]]
    if (open === null) {
      // A backtick fence cannot have backticks after it: that is inline code on one line.
      if (mark !== '`' || !rest.includes('`')) {
        open = { mark, length }
        return true
      }
      return false
    }
    // Only the same mark, at least as long and alone on its line, closes the fence.
    if (mark === open.mark && length >= open.length && rest.trim() === '') {
      open = null
    }
    return true
  }
}

/**
 * The checklist in one message, or none. An indented box is a side track of the step above it.
 * Lines inside code fences do not count, so a reply that only shows what a checklist looks like
 * is not taken for a plan. `[x]` is done, and so is `[-]` (dropped). Without a step marked as in
 * progress (`[~]`, `[>]` or `[/]`), the first open step is the current one, and so is the first
 * open side track under it; an open side track under a finished step is left as it is.
 */
export function stepsIn(message: string): Step[] {
  const steps: Step[] = []
  /** The indents of the step being read and of the steps it hangs under, outermost first. */
  const indents: number[] = []
  const fenced = fenceTracker()
  for (const line of message.split(/\r?\n/)) {
    const task = fenced(line) ? null : TASK.exec(line)
    if (!task) {
      continue
    }
    const indent = task[1].replace(/\t/g, '    ').length
    while (indents.length > 0 && indent <= indents[indents.length - 1]) {
      indents.pop()
    }
    indents.push(indent)
    const mark = task[2].toLowerCase()
    steps.push({
      // Bold marks and code ticks go; underscores stay, they are part of names like __init__.py.
      text: clip(task[3].replace(/\*\*|`/g, '').trim(), STEP_CHARS),
      status: mark === 'x' || mark === '-' ? 'done' : mark === ' ' ? 'todo' : 'current',
      depth: Math.min(indents.length - 1, MAX_DEPTH)
    })
  }
  if (steps.length < 2) {
    return []
  }
  if (!steps.some((step) => step.status === 'current')) {
    // Walk down from the first open step: it is current, and so is the first open step under it.
    let from = 0
    let depth = -1
    for (;;) {
      let found = -1
      /** The depth of a finished step whose side tracks are being passed over, or none. */
      let under = Infinity
      for (let i = from; i < steps.length && steps[i].depth > depth; i++) {
        if (steps[i].depth <= under) {
          under = steps[i].status === 'done' ? steps[i].depth : Infinity
        }
        if (steps[i].status === 'todo' && steps[i].depth <= under) {
          found = i
          break
        }
      }
      if (found < 0) {
        break
      }
      steps[found].status = 'current'
      depth = steps[found].depth
      from = found + 1
    }
  }
  if (steps.length <= STEP_COUNT) {
    return steps
  }
  // A very long plan: show the stretch around the step in progress, not just its beginning.
  const current = steps.findIndex((step) => step.status === 'current')
  const start = Math.max(0, Math.min(current - 5, steps.length - STEP_COUNT))
  return steps.slice(start, start + STEP_COUNT)
}

/** Boils the JSON that `orca agent read --json` prints down to a `History`. */
export function summarize(output: unknown): History {
  const result = isRecord(output) && isRecord(output.result) ? output.result : null
  if (!result || (isRecord(output) && output.ok === false)) {
    throw new Error('Orca answered without a history.')
  }
  const entries = Array.isArray(result.entries) ? result.entries.filter(isRecord) : []
  const said = (role: string): string[] =>
    entries
      .filter((entry) => entry.kind === 'message' && entry.role === role)
      .map((entry) => text(entry.text))
      .filter((value): value is string => value !== null)
  const user = said('user').reverse()
  const assistant = said('assistant')
  const state = text(result.state)
  const last = entries[entries.length - 1]
  const pending = [...entries]
    .reverse()
    .find((entry) => entry.kind === 'question' && entry.pending === true)
  const plans = assistant.map(stepsIn).filter((found) => found.length > 0)
  // An error counts while nothing was asked after it: an older one belongs to a turn that is over.
  const lastUserAt = entries.map((entry) => entry.kind === 'message' && entry.role === 'user').lastIndexOf(true)
  const failed = entries.slice(lastUserAt + 1).reverse().find((entry) => entry.kind === 'error')
  return {
    limited: result.limited === true,
    lastError: failed ? clip(text(failed.text) ?? 'The agent reported an error.', ERROR_CHARS) : null,
    plans,
    agent: text(result.agent),
    state,
    question: pending ? clip(text(pending.text) ?? 'The agent asked a question.', MESSAGE_CHARS) : null,
    lastUser: user[0] ? clip(user[0], MESSAGE_CHARS) : null,
    earlierUser: user.slice(1, 1 + EARLIER_COUNT).map((value) => clip(value, EARLIER_CHARS)),
    lastAssistant: assistant.length > 0 ? clip(assistant[assistant.length - 1], MESSAGE_CHARS) : null,
    runningTool:
      state === 'working' && last?.kind === 'tool' && last.state === 'running' ? text(last.name) : null
  }
}

type Env = Record<string, string | undefined>

/**
 * The Orca CLI on this machine: the one Orca names in its environment, else the one that ships
 * inside the Orca app that runs this worker. Null when neither is there. The plain name `orca`
 * is never tried: next to the app's own executable Windows resolves it to the app itself, and
 * on Linux it is often another program altogether.
 */
export function cliCommand(
  env: Env = process.env,
  runtime: { execPath: string; resourcesPath?: string; platform: string } = process as never,
  exists: (path: string) => boolean = existsSync
): string | null {
  if (env.ORCA_CLI_COMMAND && isAbsolute(env.ORCA_CLI_COMMAND) && exists(env.ORCA_CLI_COMMAND)) {
    return env.ORCA_CLI_COMMAND
  }
  const name = runtime.platform === 'win32' ? 'orca.exe' : 'orca'
  const candidates = runtime.resourcesPath ? [join(runtime.resourcesPath, 'bin', name)] : []
  // The app's resources sit beside its executable, or a few folders up from a helper process.
  let folder = dirname(runtime.execPath)
  for (let up = 0; up < 6; up++) {
    candidates.push(join(folder, 'resources', 'bin', name), join(folder, 'Resources', 'bin', name))
    const parent = dirname(folder)
    if (parent === folder) {
      break
    }
    folder = parent
  }
  return candidates.find((candidate) => exists(candidate)) ?? null
}

/** Runs the Orca CLI directly (no shell), with a time limit. */
export const runCli: CliRunner = (args) =>
  new Promise((resolve, reject) => {
    // Orca runs this worker as Node inside its own app. The CLI must not inherit that switch,
    // or the app's executable would treat the CLI arguments as a script to run.
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const cli = cliCommand()
    if (cli === null) {
      reject(new Error("Could not find Orca's command-line tool inside the Orca app."))
      return
    }
    execFile(
      cli,
      [...args],
      { timeout: 15_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env },
      (error, stdout) => {
        // The CLI prints its JSON answer even when it exits non-zero, so prefer what it said.
        if (stdout.trim() !== '') {
          resolve(stdout)
        } else {
          reject(new Error(error ? tidy(error) : 'The Orca CLI printed nothing.'))
        }
      }
    )
  })

/**
 * Reads the newest entries of one chat thread, from the paired Orca that runs it when `hostId`
 * names one. Rejects with a short reason when it cannot.
 */
export async function readHistory(
  sessionId: string,
  hostId: string | null = null,
  run: CliRunner = runCli
): Promise<History> {
  if (!SESSION_ID.test(sessionId)) {
    throw new Error('That is not an Orca session id.')
  }
  const paired = hostId ? PAIRED_HOST.exec(hostId) : null
  const printed = await run([
    'agent',
    'read',
    `orca_session_id:${sessionId}`,
    ...(paired ? ['--environment', paired[1]] : []),
    '--limit',
    String(ENTRY_LIMIT),
    '--json'
  ])
  let output: unknown
  try {
    output = JSON.parse(printed)
  } catch {
    throw new Error('The Orca CLI did not answer in JSON.')
  }
  if (isRecord(output) && output.ok === false) {
    const message = isRecord(output.error) ? text(output.error.message) : null
    throw new Error(message ?? 'Orca could not read this thread.')
  }
  return summarize(output)
}

/**
 * When the thread reached its present state, as Orca records it (`orca agent show`); null when
 * Orca does not say. While an agent works this moves with every step, so callers skip it then.
 */
export async function readStateSince(
  sessionId: string,
  hostId: string | null = null,
  run: CliRunner = runCli
): Promise<number | null> {
  if (!SESSION_ID.test(sessionId)) {
    return null
  }
  const paired = hostId ? PAIRED_HOST.exec(hostId) : null
  try {
    const output: unknown = JSON.parse(
      await run(['agent', 'show', `orca_session_id:${sessionId}`, ...(paired ? ['--environment', paired[1]] : []), '--json'])
    )
    const result = isRecord(output) && isRecord(output.result) ? output.result : null
    const places = result && Array.isArray(result.places) ? result.places.filter(isRecord) : []
    const at = places[0]?.updatedAt
    return typeof at === 'number' && at > 0 ? at : null
  } catch {
    return null
  }
}
