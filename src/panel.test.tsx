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
  assert.equal(drawn(view).includes('Steps'), false)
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
