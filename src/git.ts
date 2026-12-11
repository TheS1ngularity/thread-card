// Reads what a workspace's git checkout has changed, with local git only: no network, and
// nothing in the checkout is touched (no index refresh, no hooks, no repo-configured programs).
import { execFile } from 'node:child_process'
import type { Changes } from './protocol.ts'

/** Runs git with these arguments in a folder; resolves with its output, or null when it fails. */
export type GitRunner = (cwd: string, args: readonly string[]) => Promise<string | null>

/**
 * Options that keep git from writing or from running programs a repository's config names:
 * no optional locks (so a running agent's git is never blocked), no filesystem monitor.
 */
const SAFE = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false']
const BASES = ['origin/main', 'origin/master', 'main', 'master']

export const runGit: GitRunner = (cwd, args) =>
  new Promise((resolve) => {
    execFile(
      'git',
      [...SAFE, ...args],
      { cwd, timeout: 8_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (error, stdout) => resolve(error ? null : stdout)
    )
  })

/** `3 files changed, 26 insertions(+), 1 deletion(-)` as numbers; zeros for an empty answer. */
export function parseShortstat(output: string): { files: number; added: number; removed: number } {
  const count = (pattern: RegExp): number => Number(pattern.exec(output)?.[1] ?? 0)
  return {
    files: count(/(\d+) files? changed/),
    added: count(/(\d+) insertions?\(\+\)/),
    removed: count(/(\d+) deletions?\(-\)/)
  }
}

/** The main branch found for each folder, so later reads skip the search for it. */
const knownBases = new Map<string, string>()

/** The branch, what it changed against the project's main branch, and what is not committed. */
export async function readChanges(
  path: string,
  run: GitRunner = runGit,
  bases: Map<string, string> = knownBases
): Promise<Changes | null> {
  const head = (await run(path, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim()
  if (!head) {
    return null
  }
  const branch = head === 'HEAD' ? ((await run(path, ['rev-parse', '--short', 'HEAD']))?.trim() ?? 'detached') : head
  let base =
    bases.get(path) ??
    ((await run(path, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']))?.trim() || null)
  for (const candidate of base ? [] : BASES) {
    if ((await run(path, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`])) !== null) {
      base = candidate
      break
    }
  }
  const [diff, status] = await Promise.all([
    base ? run(path, ['diff', '--shortstat', '--no-ext-diff', '--no-textconv', '--merge-base', base]) : null,
    run(path, ['status', '--porcelain=v1', '--untracked-files=normal'])
  ])
  // Remember a main branch that answered; forget one that stopped answering.
  if (base && diff !== null) {
    bases.set(path, base)
  } else {
    bases.delete(path)
  }
  return {
    branch,
    base: diff === null ? null : base,
    ...parseShortstat(diff ?? ''),
    uncommitted: status === null ? null : status.split('\n').filter((line) => line.trim() !== '').length
  }
}
