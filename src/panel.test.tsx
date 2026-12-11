// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { CardState } from './protocol.ts'
import { samples } from './samples.ts'

async function shown(card: CardState) {
  const view = await mount(panel, { host: mockHost({ requests: { 'card.get': () => card } }) })
  return view
}

/** Everything the panel drew, titles and descriptions of rows included, as one string. */
function drawn(view: { tree(): unknown }): string {
  return JSON.stringify(view.tree())
}

test('shows the selected thread, its state and both sides of the talk', async () => {
  const view = await shown(samples.done)
  assert.ok(drawn(view).includes('Add CSV export to the reports page'))
  assert.ok(drawn(view).includes('Done'))
  assert.ok(drawn(view).includes('You last asked'))
  assert.ok(drawn(view).includes('Agent last said'))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('lists the steps with how many are done, and leaves the row out without a plan', async () => {
  let view = await shown(samples.done)
  assert.ok(drawn(view).includes('2 of 4 done'))
  assert.ok(drawn(view).includes('Test an empty report'))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
  view = await shown(samples.noSteps)
  assert.equal(drawn(view).includes('Progress'), false)
  await view.unmount()
})

test('nests side tracks under their step and counts only the steps of the plan', async () => {
  const view = await shown(samples.sideTrack)
  assert.ok(drawn(view).includes('1 of 4 done'))
  // Side tracks are set in under their step, one level per depth.
  assert.deepEqual(
    samples.sideTrack.steps.map((step) => panel.stepTitle(step).search(/\S/)),
    [0, 0, 4, 4, 8, 0, 0]
  )
  assert.equal(panel.stepTitle(samples.sideTrack.steps[4]).trim(), '○ Rounding in the totals query')
  assert.equal(view.findAll({ type: 'ListItem' }).filter((item) => item.props.current === true).length, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('pressing a step drafts a message and copies it, without sending anything', async () => {
  const copied: string[] = []
  const host = mockHost({
    requests: {
      'card.get': () => samples.done,
      'draft.copy': ({ text }) => (copied.push(text), { copied: true })
    }
  })
  const view = await mount(panel, { host })
  await view.press(view.findAll({ type: 'ListItem' })[3])
  assert.equal(copied.length, 1)
  assert.match(copied[0], /^Let's move on to "Update the user guide"\./)
  assert.match(copied[0], /where "Test an empty report" stands/)
  assert.ok(drawn(view).includes('Message copied'))
  await view.press({ text: 'Dismiss' })
  assert.equal(drawn(view).includes('Message copied'), false)
  assert.deepEqual(host.calls.filter((call) => !call.method.startsWith('plugin.')), [])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('says how long it waits or when it finished, and when you last opened it', async () => {
  let view = await shown(samples.question)
  assert.ok(drawn(view).includes('Waiting on you for '))
  assert.ok(drawn(view).includes('Last opened '))
  await view.unmount()
  view = await shown(samples.done)
  assert.ok(drawn(view).includes('Finished '))
  await view.unmount()
  view = await shown(samples.working)
  assert.equal(drawn(view).includes('Finished '), false)
  await view.unmount()
})

test('shows the branch and its changes in one row, and the last error when there is one', async () => {
  let view = await shown(samples.done)
  assert.ok(drawn(view).includes('reports-csv-export'))
  assert.ok(drawn(view).includes('3 files, +126 −8 vs origin/main · 2 uncommitted'))
  assert.equal(drawn(view).includes('Last error'), false)
  assert.deepEqual(view.warnings, [])
  await view.unmount()
  view = await shown(samples.failed)
  assert.ok(drawn(view).includes('Last error'))
  assert.ok(drawn(view).includes('Nothing uncommitted'))
  assert.deepEqual(view.errors, [])
  await view.unmount()
  assert.equal(panel.changesLine({ branch: 'b', base: 'main', files: 1, added: 2, removed: 0, uncommitted: null }), '1 file, +2 −0 vs main')
  assert.equal(panel.changesLine({ branch: 'b', base: 'main', files: 0, added: 0, removed: 0, uncommitted: 0 }), 'No changes vs main · nothing uncommitted')
})

test('takes a card the worker pushes, unless it is for another thread', async () => {
  const view = await shown(samples.done)
  await view.post('card.changed', samples.question)
  assert.ok(drawn(view).includes('Waiting on your answer'))
  await view.post('card.changed', { ...samples.failed, sessionId: 'another-thread', title: 'Elsewhere' })
  assert.equal(drawn(view).includes('Elsewhere'), false)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('keeps earlier plans in a folded row, with their counts', async () => {
  let view = await shown(samples.earlierPlans)
  assert.ok(drawn(view).includes('Earlier plans'))
  assert.ok(drawn(view).includes('2 plans'))
  // Folded: the steps of an earlier plan are not drawn until the row is opened.
  // (The list items drawn are the current plan's steps plus the one branch row.)
  assert.equal(view.findAll({ type: 'ListItem' }).length, samples.earlierPlans.steps.length + 1)
  assert.equal(panel.doneCount(samples.earlierPlans.earlier[0].steps), '2 of 3 done')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
  view = await shown(samples.done)
  assert.equal(drawn(view).includes('Earlier plans'), false)
  await view.unmount()
})

test('puts an open question first and says it needs you', async () => {
  const view = await shown(samples.question)
  assert.ok(drawn(view).includes('Needs you'))
  assert.ok(drawn(view).includes('Waiting on your answer'))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('names the tool while the agent works', async () => {
  const view = await shown(samples.working)
  assert.ok(drawn(view).includes('Working'))
  assert.ok(drawn(view).includes('Running Bash'))
  await view.unmount()
})

test('says so when the selected tab is not a chat, or Orca cannot be read', async () => {
  let view = await shown(samples.notAChat)
  assert.ok(drawn(view).includes('No chat thread selected'))
  await view.unmount()
  view = await shown(samples.unreadable)
  assert.ok(drawn(view).includes('Cannot tell which thread is selected'))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('the refresh button asks for a fresh read', async () => {
  const asked: boolean[] = []
  const host = mockHost({
    requests: {
      'card.get': (input) => {
        asked.push(input?.force === true)
        return samples.done
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ label: 'Read this thread again' })
  assert.equal(asked.at(-1), true)
  await view.unmount()
})

test('pressing the step in progress drafts a message too, and so does pressing a step again', async () => {
  const copied: string[] = []
  const host = mockHost({
    requests: {
      'card.get': () => samples.done,
      'draft.copy': ({ text }) => (copied.push(text), { copied: true })
    }
  })
  const view = await mount(panel, { host })
  // Step 2 is the one in progress.
  await view.press(view.findAll({ type: 'ListItem' })[2])
  assert.equal(copied.length, 1)
  assert.match(copied[0], /^Let's continue with the step in progress, "Test an empty report"/)
  await view.press(view.findAll({ type: 'ListItem' })[2])
  assert.equal(copied.length, 2)
  assert.equal(view.findAll({ type: 'ListItem' })[2].props.current, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('a draft made in one thread is not shown in another', async () => {
  let card: CardState = samples.done
  const host = mockHost({
    requests: { 'card.get': () => card, 'draft.copy': () => ({ copied: true }) }
  })
  const view = await mount(panel, { host })
  await view.press(view.findAll({ type: 'ListItem' })[3])
  assert.ok(drawn(view).includes('Message copied'))
  card = { ...samples.done, sessionId: '99999999-2222-4333-8444-555555555555', title: 'Another thread' }
  await view.post('card.changed', samples.done)
  await new Promise((resolve) => setTimeout(resolve, 400))
  await view.settled()
  assert.ok(drawn(view).includes('Another thread'))
  assert.equal(drawn(view).includes('Message copied'), false)
  await view.unmount()
})
