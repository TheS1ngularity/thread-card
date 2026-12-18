// Finds the newest question card of a chat and what the person answered, in Orca's own chat
// database (`agent-session-domain.db`), opened read-only and closed again. Orca's CLI gives a
// question's text but not its options or its answer, so this is the one place they can be read.
// The database is Orca's internal store, not an interface: anything unexpected in it gives null,
// and the card then shows what the CLI gives.
import { join } from 'node:path'
import type { Asked } from './protocol.ts'
import { userDataDir } from './selected-thread.ts'

/** A paired Orca's host id: its chats are stored on that machine, not in this database. */
const PAIRED_HOST = /^runtime:/
const QUESTION_CHARS = 600
const ANSWER_CHARS = 600
const QUESTION_COUNT = 4

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function clip(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1).trimEnd()}…`
}

/**
 * The card from one stored question record: its `payload_json` (parsed) and its lifecycle state.
 * Orca writes `body.questions` (each with `id`, `question`, `header`, `options[{id, label}]`) and,
 * once it is settled, `body.resolution` with `state`, `answers[{questionId, optionIds, other}]`
 * and `resolvedAt`.
 */
export function askedFrom(payload: unknown, lifecycle: string | null): Asked | null {
  const body = isRecord(payload) && isRecord(payload.body) ? payload.body : null
  if (!body || !Array.isArray(body.questions)) {
    return null
  }
  const resolution = isRecord(body.resolution) ? body.resolution : null
  const settled = text(resolution?.state) ?? lifecycle
  const state: Asked['state'] =
    settled === 'resolved' ? 'answered' : settled === 'cancelled' ? 'dismissed' : 'waiting'
  const answers = Array.isArray(resolution?.answers) ? resolution.answers.filter(isRecord) : []
  const items: Asked['items'] = []
  for (const question of body.questions.slice(0, QUESTION_COUNT)) {
    if (!isRecord(question)) {
      continue
    }
    const asked = text(question.question)
    if (!asked) {
      continue
    }
    const options = Array.isArray(question.options) ? question.options.filter(isRecord) : []
    const given = answers.find((answer) => answer.questionId === question.id)
    let answer: string | null = null
    if (given) {
      const picked = (Array.isArray(given.optionIds) ? given.optionIds : [])
        .map((id) => text(options.find((option) => option.id === id)?.label))
        .filter((label): label is string => label !== null)
      const typed = text(given.other)
      const parts = typed ? [...picked, typed] : picked
      answer = parts.length === 0 ? null : clip(parts.join(', '), ANSWER_CHARS)
    }
    items.push({ question: clip(asked, QUESTION_CHARS), header: text(question.header), answer })
  }
  if (items.length === 0) {
    return null
  }
  const at = resolution?.resolvedAt
  return { state, items, at: typeof at === 'number' && Number.isFinite(at) ? at : null }
}

/** The newest question record of the chat's present history; one indexed lookup. */
const NEWEST_QUESTION = `
  SELECT i.lifecycle_state AS lifecycle, i.payload_json AS payload
  FROM journal_items i
  JOIN journal_chat_state s ON s.session_id = i.session_id AND s.epoch = i.epoch
  WHERE i.session_id = ? AND i.kind = 'question' AND i.hidden = 0
  ORDER BY i.ordinal DESC
  LIMIT 1`

/**
 * The newest question card of a chat on this machine, with its answers. Null for a chat on a
 * paired Orca, a chat that never asked, and whenever the database cannot be read as expected.
 * Never throws.
 */
export async function readAsked(
  sessionId: string,
  hostId: string | null,
  dataDir: string = userDataDir()
): Promise<Asked | null> {
  if (hostId !== null && PAIRED_HOST.test(hostId)) {
    return null
  }
  try {
    const sqlite = await import('node:sqlite')
    // `timeout`: wait briefly instead of failing when Orca holds the file for a moment.
    const database = new sqlite.DatabaseSync(join(dataDir, 'agent-session-domain.db'), {
      readOnly: true,
      timeout: 250
    })
    try {
      const row = database.prepare(NEWEST_QUESTION).get(sessionId)
      if (!isRecord(row) || typeof row.payload !== 'string') {
        return null
      }
      return askedFrom(JSON.parse(row.payload) as unknown, text(row.lifecycle))
    } finally {
      database.close()
    }
  } catch {
    return null
  }
}
