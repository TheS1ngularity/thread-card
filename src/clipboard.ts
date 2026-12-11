// Puts text on the system clipboard with the tool each system ships. Orca has no clipboard call
// for plugins, and no way to put a draft into a chat's message box.
import { spawn } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import { program } from './programs.ts'

type Tool = { file: string; args: string[]; encode: (text: string) => Buffer }

const utf8 = (text: string): Buffer => Buffer.from(text, 'utf8')
/** `clip.exe` takes Unicode as UTF-16; a byte-order mark would end up in the copied text. */
const utf16 = (text: string): Buffer => Buffer.from(text, 'utf16le')

/** The clipboard tools worth trying on this system, likeliest first. */
export function clipboardTools(
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env
): Tool[] {
  if (platform === 'win32') {
    const root = env.SystemRoot ?? env.windir ?? 'C:\\Windows'
    return [{ file: join(root, 'System32', 'clip.exe'), args: [], encode: utf16 }]
  }
  if (platform === 'darwin') {
    return [{ file: '/usr/bin/pbcopy', args: [], encode: utf8 }]
  }
  const x11: Tool[] = [
    { file: 'xclip', args: ['-selection', 'clipboard'], encode: utf8 },
    { file: 'xsel', args: ['--clipboard', '--input'], encode: utf8 }
  ]
  const wayland: Tool = { file: 'wl-copy', args: [], encode: utf8 }
  return env.WAYLAND_DISPLAY ? [wayland, ...x11] : [...x11, wayland]
}

function feed(tool: Tool, text: string): Promise<boolean> {
  return new Promise((resolve) => {
    // Always run by full path: a bare name could be answered by a file in the working folder.
    const file = isAbsolute(tool.file) ? tool.file : program(tool.file)
    if (file === null) {
      resolve(false)
      return
    }
    const child = spawn(file, tool.args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
    const timer = setTimeout(() => child.kill(), 5_000)
    const finish = (ok: boolean): void => {
      clearTimeout(timer)
      resolve(ok)
    }
    child.on('error', () => finish(false))
    child.on('close', (code) => finish(code === 0))
    child.stdin.on('error', () => undefined)
    child.stdin.end(tool.encode(text))
  })
}

/** Copies `text` to the clipboard; false when this system has no tool that takes it. */
export async function copyText(text: string, tools: Tool[] = clipboardTools()): Promise<boolean> {
  for (const tool of tools) {
    if (await feed(tool, text)) {
      return true
    }
  }
  return false
}
