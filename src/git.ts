// Reads what a workspace's git checkout has changed, with the git installed on this machine.
//
// Git is run by its full path, never fetches, and takes no locks. It still is git: in a
// workspace whose repository config names filter programs, git runs them, exactly as it does
// when Orca or an agent runs `git status` there.
import { execFile } from 'node:child_process'
import { program } from './programs.ts'
import type { Changes } from './protocol.ts'

/** Runs git with these arguments in a folder; resolves with its output, or null when it fails. */
export type GitRunner = (cwd: string, args: readonly string[]) => Promise<string | null>

/** No optional locks (a running agent's git is never blocked) and no filesystem monitor. */
const SAFE = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false']
const BASES = ['origin/main', 'origin/master', 'main', 'master']

export const runGit: GitRunner = (cwd, args) =>
  new Promise((resolve) => {
    const git = program('git')
    if (git === null) {
      resolve(null)
      return
    }
    execFile(
      git,
      [...SAFE, ...args],
      {
        cwd,
        timeout: 8_000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          // Never ask for a password, never fetch what a partial clone lacks, and answer in
          // English so the numbers can be read.
          GIT_TERMINAL_PROMPT: '0',
          GIT_NO_LAZY_FETCH: '1',
          GIT_OPTIONAL_LOCKS: '0',
          LC_ALL: 'C',
          LANGUAGE: 'C'
        }
      },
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
  // `symbolic-ref` also names the branch of a repository that has no commit yet.
  const branch =
    (await run(path, ['symbolic-ref', '--quiet', '--short', 'HEAD']))?.trim() ||
    (await run(path, ['rev-parse', '--short', 'HEAD']))?.trim()
  if (!branch) {
    return null
  }
  const exists = async (ref: string): Promise<boolean> =>
    (await run(path, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])) !== null
  let base = bases.get(path) ?? null
  if (base === null) {
    // What the remote calls its main branch, when that branch is still here; else the usual names.
    const named = (await run(path, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']))?.trim()
    for (const candidate of [...(named ? [named] : []), ...BASES]) {
      if (await exists(candidate)) {
        base = candidate
        break
      }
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
