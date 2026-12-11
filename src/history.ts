// Reads a chat thread's recent history with Orca's own CLI (`orca agent read`) and boils it
// down to what the card shows. Reading never starts or changes the agent.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Step } from './protocol.ts'

export type History = {
  /** True when the thread has more entries than the read returned. */
  limited: boolean
  steps: Step[]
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
const STEP_COUNT = 30
/** A Markdown task-list line: `- [ ] todo`, `- [x] done`, `1. [~] in progress`. */
const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX~>/-])\]\s+(\S.*)$/
const FENCE = /^\s*(```|~~~)/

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

/**
 * The checklist in one message, or none. Lines inside code fences do not count, so a reply that
 * only shows what a checklist looks like is not taken for a plan. Without a step marked as in
 * progress (`[~]`, `[>]`, `[/]` or `[-]`), the first open step is the current one.
 */
export function stepsIn(message: string): Step[] {
  const steps: Step[] = []
  let fenced = false
  for (const line of message.split(/\r?\n/)) {
    if (FENCE.test(line)) {
      fenced = !fenced
      continue
    }
    const task = fenced ? null : TASK.exec(line)
    if (task) {
      const mark = task[1].toLowerCase()
      steps.push({
        text: clip(task[2].replace(/\*\*|__|`/g, '').trim(), STEP_CHARS),
        status: mark === 'x' ? 'done' : mark === ' ' ? 'todo' : 'current'
      })
    }
  }
  if (steps.length < 2) {
    return []
  }
  const firstOpen = steps.find((step) => step.status === 'todo')
  if (firstOpen && !steps.some((step) => step.status === 'current')) {
    firstOpen.status = 'current'
  }
  return steps.slice(0, STEP_COUNT)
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
  const steps =
    [...assistant]
      .reverse()
      .map(stepsIn)
      .find((found) => found.length > 0) ?? []
  return {
    limited: result.limited === true,
    steps,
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
 * inside the Orca app that runs this worker, else `orca` on the PATH. The plain name comes last
 * because, next to the app's own executable, Windows resolves `orca` to the app itself.
 */
export function cliCommand(
  env: Env = process.env,
  runtime: { execPath: string; resourcesPath?: string; platform: string } = process as never,
  exists: (path: string) => boolean = existsSync
): string {
  if (env.ORCA_CLI_COMMAND) {
    return env.ORCA_CLI_COMMAND
  }
  const name = runtime.platform === 'win32' ? 'orca.exe' : 'orca'
  const app = dirname(runtime.execPath)
  const shipped = [
    runtime.resourcesPath ? join(runtime.resourcesPath, 'bin', name) : null,
    join(app, 'resources', 'bin', name),
    join(app, '..', 'Resources', 'bin', name)
  ].find((candidate): candidate is string => candidate !== null && exists(candidate))
  return shipped ?? 'orca'
}

/** The first line of an error, short enough for the card. */
function reason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return clip(message.split(/\r?\n/)[0].trim() || 'The Orca CLI could not be run.', 200)
}

/** Runs the Orca CLI directly (no shell), with a time limit. */
export const runCli: CliRunner = (args) =>
  new Promise((resolve, reject) => {
    // Orca runs this worker as Node inside its own app. The CLI must not inherit that switch,
    // or the app's executable would treat the CLI arguments as a script to run.
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    execFile(
      cliCommand(),
      [...args],
      { timeout: 15_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env },
      (error, stdout) => {
        // The CLI prints its JSON answer even when it exits non-zero, so prefer what it said.
        if (stdout.trim() !== '') {
          resolve(stdout)
        } else {
          reject(new Error(error ? reason(error) : 'The Orca CLI printed nothing.'))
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
