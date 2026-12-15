// Finds the chat thread that is selected in Orca's window.
//
// Orca has no plugin API for this yet, so it is read from the state file Orca keeps for its own
// use (`profile-state.db`). The file is opened read-only, read, and closed again each time.
// Its layout is Orca's private business and may change: every step here fails soft and says why.
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { tidy } from './programs.ts'
import { SESSION_ID } from './protocol.ts'

export type Selected =
  | {
      kind: 'chat'
      sessionId: string
      title: string
      agent: string | null
      /** The Orca host that runs the thread: `local`, `runtime:<id>` for a paired Orca, or null. */
      hostId: string | null
      /** The workspace's folder, when it is on this machine. */
      workspacePath: string | null
      /** When the thread was started (ms since the epoch). */
      startedAt: number | null
      /** When each chat of the workspace was last opened, by session id; the selected one included. */
      openedAt: Record<string, number>
      /** The workspace's other chats that were opened most recently, newest first. */
      neighbours: Neighbour[]
    }
  | {
      /** A workspace on a paired Orca: Orca keeps which of its chats is open, and its list of
       *  tabs, on that machine only; what this one holds can be a day old, so neither is shown. */
      kind: 'remote'
      /** The workspace's folder name. */
      workspace: string
    }
  | { kind: 'other'; detail: string }
  | { kind: 'unreadable'; detail: string }

/** Another chat of the selected thread's workspace. */
export type Neighbour = {
  sessionId: string
  title: string
  agent: string | null
  hostId: string | null
  startedAt: number | null
}

/** How many neighbours are named. */
const NEIGHBOURS = 6

/** Reads one part of Orca's state by its domain and key; undefined when it is absent. */
export type PartReader = (domain: string, key: readonly string[]) => unknown

/** Where Orca keeps the tabs of workspaces on this machine, and of those on another host. */
const LOCAL = 'workspaceSession'
const BY_HOST = 'workspaceSessionsByHostId'

type Env = Record<string, string | undefined>

const TAB_PREFIX = 'structured-agent-session-'

/** The folder where Orca keeps its data on this machine. */
export function userDataDir(
  env: Env = process.env,
  platform: string = process.platform,
  home: string = homedir()
): string {
  if (env.ORCA_USER_DATA_PATH) {
    return env.ORCA_USER_DATA_PATH
  }
  if (platform === 'win32') {
    return join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'orca')
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'orca')
  }
  return join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'orca')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function time(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/**
 * The folder of a workspace id (`<project id>::<path>`), when Orca on this machine can reach it
 * as a plain local folder: not on another host, and not inside WSL.
 */
export function localPath(workspace: string, host: string | null): string | null {
  const path = workspace.includes('::') ? workspace.slice(workspace.indexOf('::') + 2) : ''
  const local = host === null || host === 'local'
  // A drive path or a rooted path; nothing on a network share or inside WSL (two leading slashes).
  const plain = /^(?:[A-Za-z]:[\\/]|\/)/.test(path) && !/^[\\/]{2}/.test(path)
  return local && plain ? path : null
}

/** Picks the selected chat out of Orca's workspace state. Pure: `part` does the reading. */
export function pickSelected(part: PartReader): Selected {
  const workspace = part(LOCAL, ['activeWorktreeId'])
  if (typeof workspace !== 'string' || workspace === '') {
    return { kind: 'other', detail: 'No workspace is open.' }
  }
  const host = text(part(LOCAL, ['activeWorkspaceExecutionHostId']))
  // A workspace on another host has its tabs filed under that host; try the likelier place first.
  const places: (() => (name: string) => unknown)[] = [
    () => (name) => part(LOCAL, [name, workspace]),
    () => (name) => (host ? part(BY_HOST, [host, name, workspace]) : undefined)
  ]
  if (host && host !== 'local') {
    places.reverse()
  }
  const read =
    places.map((place) => place()).find((candidate) => candidate('tabGroups') !== undefined) ??
    (() => undefined)
  const tabs = records(read('unifiedTabs'))
  const chatOf = (item: Record<string, unknown>): Neighbour => ({
    sessionId: text(item.entityId) ?? '',
    title: text(item.customLabel) ?? text(item.label) ?? 'Untitled thread',
    agent: text(item.agentSessionAgent),
    hostId: text(item.executionHostId) ?? host,
    startedAt: time(item.createdAt)
  })
  const chats = tabs.filter((item) => item.contentType === 'agent-session' && SESSION_ID.test(text(item.entityId) ?? ''))
  // On a paired Orca, a click on a chat is kept on that machine; what this one holds can be a
  // day old (measured with Orca 1.4.304), so it is not believed.
  if (host?.startsWith('runtime:')) {
    const name = workspace.includes('::') ? workspace.slice(workspace.indexOf('::') + 2) : workspace
    return { kind: 'remote', workspace: name.split(/[\\/]/).filter(Boolean).pop() ?? name }
  }
  const groups = records(read('tabGroups'))
  const groupId = read('activeGroupIdByWorktree')
  const group = groups.find((item) => item.id === groupId) ?? (groups.length === 1 ? groups[0] : undefined)
  // Orca also keeps the selected tab per workspace. It is the second choice, for when no tab
  // group names one, and only believed when that tab is still open.
  const perWorkspace = text(read('activeTabIdByWorktree'))
  const tabId =
    text(group?.activeTabId) ?? (perWorkspace && tabs.some((item) => item.id === perWorkspace) ? perWorkspace : null)
  if (tabId === null) {
    return { kind: 'other', detail: 'No chat thread is selected.' }
  }
  const tab = tabs.find((item) => item.id === tabId)
  const fromTabId = tabId.startsWith(TAB_PREFIX) ? tabId.slice(TAB_PREFIX.length) : null
  const sessionId = [text(tab?.entityId), fromTabId].find(
    (candidate): candidate is string => candidate !== null && SESSION_ID.test(candidate)
  )
  const isChat = tab ? tab.contentType === 'agent-session' : fromTabId !== null
  if (!isChat || !sessionId) {
    return { kind: 'other', detail: 'The selected tab is not a chat thread.' }
  }
  const neighbours = chats
    .filter((item) => item.entityId !== sessionId && time(item.lastFocusedAt) !== null)
    .sort((a, b) => (time(b.lastFocusedAt) ?? 0) - (time(a.lastFocusedAt) ?? 0))
    .slice(0, NEIGHBOURS)
    .map(chatOf)
  return {
    kind: 'chat',
    neighbours,
    sessionId,
    title: text(tab?.customLabel) ?? text(tab?.label) ?? 'Untitled thread',
    agent: text(tab?.agentSessionAgent),
    hostId: text(tab?.executionHostId) ?? host,
    workspacePath: localPath(workspace, text(tab?.executionHostId) ?? host),
    startedAt: time(tab?.createdAt),
    openedAt: Object.fromEntries(
      tabs.flatMap((item) => {
        const id = text(item.entityId)
        const at = time(item.lastFocusedAt)
        return item.contentType === 'agent-session' && id && at ? [[id, at]] : []
      })
    )
  }
}

function profileStatePath(dataDir: string): string {
  const index: unknown = JSON.parse(readFileSync(join(dataDir, 'orca-profile-index.json'), 'utf8'))
  const profile = isRecord(index) ? text(index.activeProfileId) : null
  if (!profile || !/^[\w.-]+$/.test(profile) || /^\.+$/.test(profile)) {
    throw new Error('Orca names no active profile.')
  }
  return join(dataDir, 'profiles', profile, 'profile-state.db')
}

/** Size and write time of a file, as one comparable value; empty when it is not there. */
function stamp(path: string): string {
  try {
    const { size, mtimeMs } = statSync(path)
    return `${size}:${mtimeMs}`
  } catch {
    return ''
  }
}

/** The last answer, with what the state files looked like when it was read. */
let lastRead: { dataDir: string; stamps: string; at: number; selected: Selected } | null = null
/** Even when the files look unchanged, the state is read again after this long. */
const REREAD_MS = 1_000

/**
 * Reads Orca's state file and picks the selected chat. Never throws. It is asked several times
 * a second, so the file is only opened when it (or its write-ahead log) has changed, or once a
 * second; in between, the last answer is given again.
 */
export async function readSelected(dataDir: string = userDataDir()): Promise<Selected> {
  let sqlite: typeof import('node:sqlite')
  try {
    sqlite = await import('node:sqlite')
  } catch {
    return { kind: 'unreadable', detail: 'This Orca runs plugins on a Node.js without SQLite.' }
  }
  try {
    const path = profileStatePath(dataDir)
    const stamps = `${stamp(path)}|${stamp(`${path}-wal`)}`
    const now = Date.now()
    if (lastRead && lastRead.dataDir === dataDir && lastRead.stamps === stamps && now - lastRead.at < REREAD_MS) {
      return lastRead.selected
    }
    // `timeout`: wait briefly instead of failing when Orca holds the file for a moment.
    const database = new sqlite.DatabaseSync(path, { readOnly: true, timeout: 250 })
    try {
      const query = database.prepare(
        'SELECT payload FROM profile_state_document_parts WHERE domain = ? AND part_key = ?'
      )
      const selected = pickSelected((domain, key) => {
        const row = query.get(domain, JSON.stringify(key))
        const payload = isRecord(row) ? row.payload : undefined
        return typeof payload === 'string' ? (JSON.parse(payload) as unknown) : undefined
      })
      lastRead = { dataDir, stamps, at: now, selected }
      return selected
    } finally {
      database.close()
    }
  } catch (error) {
    return { kind: 'unreadable', detail: `Orca's state could not be read: ${tidy(error)}` }
  }
}
