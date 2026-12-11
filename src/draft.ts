// Writes the message a person would likely send next about one step of the plan. Plain
// templates, no model: the text is a starting point to edit, and it is never sent by the plugin.
import type { Step } from './protocol.ts'

/** The step a side track hangs under, when `index` is one. */
function parentOf(steps: readonly Step[], index: number): Step | null {
  for (let i = index - 1; i >= 0; i--) {
    if (steps[i].depth < steps[index].depth) {
      return steps[i]
    }
  }
  return null
}

/** A message that picks the work up at `steps[index]`, given where the plan stands; null when there is no such step. */
export function draftFor(steps: readonly Step[], index: number): string | null {
  const step = steps[index]
  if (!step) {
    return null
  }
  const parent = parentOf(steps, index)
  const where = parent ? ` (a side track of "${parent.text}")` : ''
  if (step.status === 'done') {
    return `About the finished step "${step.text}"${where}: remind me briefly what was done and how it was checked.`
  }
  if (step.status === 'current') {
    return `Let's continue with the step in progress, "${step.text}"${where}. First say in a sentence or two where it stands, then carry on.`
  }
  // The innermost step in progress is the one the agent is actually on.
  const current = [...steps].reverse().find((other) => other.status === 'current')
  const handover = current ? ` Before switching, say in one sentence where "${current.text}" stands.` : ''
  return `Let's move on to "${step.text}"${where}.${handover}`
}
