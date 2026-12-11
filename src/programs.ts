// Finds the programs the plugin runs, and tidies what it shows of their errors.
//
// A program is always run by its full path. Run by bare name, Windows would look in the
// working folder first, so a `git.exe` planted in a workspace would run instead of git.
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

type Env = Record<string, string | undefined>

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * The full path of a program on the PATH, or null. Only absolute PATH folders count: never the
 * working folder, and never a relative entry such as `.`.
 */
export function findProgram(
  name: string,
  env: Env = process.env,
  platform: string = process.platform,
  exists: (path: string) => boolean = isFile
): string | null {
  const folders = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : delimiter)
  const endings =
    platform === 'win32'
      ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
          .split(';')
          .map((ending) => ending.trim().toLowerCase())
          // Scripts need a shell to run; the plugin never uses one.
          .filter((ending) => ending === '.exe' || ending === '.com')
      : ['']
  for (const folder of folders) {
    const clean = folder.trim().replace(/^"|"$/g, '')
    if (clean === '' || !isAbsolute(clean)) {
      continue
    }
    for (const ending of endings) {
      const candidate = join(clean, name + ending)
      if (exists(candidate)) {
        return candidate
      }
    }
  }
  return null
}

const found = new Map<string, string | null>()

/** `findProgram`, remembered: a program that was found is not looked up again. */
export function program(name: string): string | null {
  const known = found.get(name)
  if (known && existsSync(known)) {
    return known
  }
  const path = findProgram(name)
  found.set(name, path)
  return path
}

/**
 * An error message fit to show and to paste into a bug report: its first line, cut short, with
 * the person's home folder written as `~`.
 */
export function tidy(error: unknown, home: string = homedir(), limit = 200): string {
  const message = (error instanceof Error ? error.message : String(error)).split(/\r?\n/)[0].trim()
  let shown = message
  for (const variant of new Set([home, home.replace(/\\/g, '/'), home.replace(/\//g, '\\')])) {
    if (variant.length > 1) {
      shown = shown.split(variant).join('~')
      const lower = variant.toLowerCase()
      let at = shown.toLowerCase().indexOf(lower)
      while (at >= 0) {
        shown = `${shown.slice(0, at)}~${shown.slice(at + variant.length)}`
        at = shown.toLowerCase().indexOf(lower)
      }
    }
  }
  return shown.length <= limit ? shown : `${shown.slice(0, limit - 1).trimEnd()}…`
}
