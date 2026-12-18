// `orca plugin test .` runs this in Node. The panel's markup is checked as text, with made-up threads.
import { assert, test } from 'orca/testing'
import { draftFor } from './draft.ts'
import type { ThreadCard } from './protocol.ts'
import { samples } from './samples.ts'
import { changesLine, doneCount, markdown, plain, render, span, stepsOf, switching } from './view.ts'

const now = 1_750_000_000_000
const view = (card: Parameters<typeof render>[0], extra = {}) => render(card, { now, ...extra })

test('shows the thread, its state, and both sides of the talk', () => {
  const html = view(samples.done)
  assert.ok(html.includes('Add CSV export to the reports page'))
  assert.ok(html.includes('>Done<'))
  assert.ok(html.includes('claude · finished 3h ago'))
  assert.ok(html.includes('You asked'))
  assert.ok(html.includes('Agent said'))
})

test('draws one progress segment per step of the plan and counts only those', () => {
  const html = view(samples.sideTrack)
  assert.equal(doneCount(samples.sideTrack.steps), '1 of 4 done')
  assert.ok(html.includes('1 of 4 done'))
  assert.equal((html.match(/<i class="(done|current|todo)"><\/i>/g) ?? []).length, 4)
})

test('sets side tracks in under their step, deepest ones further in', () => {
  const html = view(samples.sideTrack)
  assert.ok(html.includes('<ul class="sub">'))
  assert.ok(html.includes('class="d1"'))
  assert.ok(html.includes('class="d2"'))
  assert.ok(html.includes('Rounding in the totals query'))
})

test('hangs the question on the step in progress and says it needs you', () => {
  const html = view(samples.question)
  assert.ok(html.includes('Needs you'))
  assert.ok(html.includes('Waiting on your answer'))
  const question = html.indexOf('Should it, or only the columns on screen?')
  assert.ok(question > html.indexOf('Test an empty report'))
  assert.ok(question < html.indexOf('Update the user guide'))
})

test('names the running tool with a pulse on the live step while the agent works', () => {
  const html = view(samples.working)
  assert.ok(html.includes('Running Bash'))
  assert.ok(html.includes('nd live pulse'))
})

test('ends the timeline with "Finished" when every step is done', () => {
  const html = view(samples.allDone)
  assert.ok(html.includes('Finished 3h ago'))
  assert.equal(html.includes('nd live pulse'), false)
})

test('without a plan, the timeline still shows what was asked and said', () => {
  const html = view(samples.noSteps)
  assert.equal(html.includes('class="segs'), false)
  assert.ok(html.includes('You asked'))
  assert.ok(html.includes('Agent said'))
})

test('shows the branch and its changes, and the last error when there is one', () => {
  assert.ok(view(samples.done).includes('3 files, +126 −8 vs origin/main · 2 uncommitted'))
  assert.equal(changesLine(samples.failed.changes), 'Nothing uncommitted')
  assert.ok(view(samples.failed).includes('API Error: the request timed out after 3 attempts.'))
})

test('folds earlier plans away with their counts, and their steps can be pressed', () => {
  const html = view(samples.earlierPlans)
  assert.ok(html.includes('2 earlier plans'))
  assert.ok(html.includes('2 of 3 done · 5h ago'))
  assert.ok(html.includes('data-plan="1" data-index="0"'))
  assert.equal(stepsOf(samples.earlierPlans, '1')[0].text, 'Reproduce the slow reports page')
})

test('a pressed step drafts a message about that step', () => {
  const steps = stepsOf(samples.done, 'now')
  assert.match(draftFor(steps, 2) ?? '', /continue with the step in progress, "Test an empty report"/)
  assert.match(draftFor(steps, 3) ?? '', /move on to "Update the user guide"/)
  assert.ok(view(samples.done).includes('data-plan="now" data-index="3"'))
})

test('a drafted message shows with "Copied" in its box, in its own thread only', () => {
  const draft = { sessionId: samples.done.sessionId, text: 'Pick this up again.', copied: true }
  const html = view(samples.done, { draft })
  assert.ok(html.includes('Pick this up again.'))
  assert.ok(html.includes('Copied</span>'))
  assert.ok(html.includes('data-dismiss'))
  assert.ok(view(samples.done, { draft: { ...draft, copied: false } }).includes('Not copied'))
  const other: ThreadCard = { ...samples.done, sessionId: '99999999-2222-4333-8444-555555555555' }
  assert.equal(view(other, { draft }).includes('Pick this up again.'), false)
})

test('escapes whatever a thread says', () => {
  const html = view({ ...samples.done, title: '<img src=x onerror=alert(1)>', lastUser: '"><script>x</script>' })
  assert.equal(html.includes('<img src=x'), false)
  assert.equal(html.includes('<script>'), false)
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
})

test('renders a safe subset of Markdown', () => {
  assert.equal(markdown('**Done.** See `a.ts`\n\n- one\n- two'), '<p><strong>Done.</strong> See <code>a.ts</code></p><ul><li>one</li><li>two</li></ul>')
  assert.equal(markdown('<b>x</b>'), '<p>&lt;b&gt;x&lt;/b&gt;</p>')
  assert.equal(plain('**Done.** See `a.ts`\n\n- one\n- two'), 'Done. See a.ts one two')
})

test('says so when the tab is not a chat, Orca cannot be read, or the worker is silent', () => {
  assert.ok(view(samples.notAChat).includes('No chat thread selected'))
  assert.ok(view(samples.unreadable).includes('Cannot tell which thread is selected'))
  assert.ok(view(null, { failure: 'timeout' }).includes('Thread Card is not answering'))
  assert.ok(view(samples.done, { failure: 'timeout' }).includes('This card may be out of date. timeout'))
  assert.ok(view(samples.loading).includes('Reading the thread'))
})

test('writes short spans of time', () => {
  assert.equal(span(now - 5_000, now), 'now')
  assert.equal(span(now - 12 * 60_000, now), '12m')
  assert.equal(span(now - 3 * 3_600_000, now), '3h')
  assert.equal(span(now - 3 * 86_400_000, now), '3d')
})

test('right after a switch, only the new title and a loading view show, nothing old', () => {
  const html = view(switching(samples.question))
  assert.ok(html.includes('Add CSV export to the reports page'))
  assert.ok(html.includes('Reading'))
  assert.ok(html.includes('Reading the thread'))
  assert.equal(html.includes('Looks good.'), false)
  assert.equal(html.includes('hidden columns'), false)
  assert.equal(html.includes('Needs you'), false)
})

test('a workspace on another machine only says why the card cannot follow', () => {
  const html = view({ kind: 'none', reason: 'remote', detail: '"evaluator" runs on another machine.' })
  assert.ok(html.includes('Can&#39;t follow your clicks here'))
  assert.ok(html.includes('&quot;evaluator&quot; runs on another machine.'))
  assert.equal(html.includes('<button'), false)
})

test('shows the newest question card once answered: each question and its answer', () => {
  const html = view(samples.answered)
  assert.ok(html.includes('Last Question · 4m ago'))
  assert.ok(html.includes('Which date format should the export use?'))
  assert.ok(html.includes('<path d="M3.5 8.5l3 3 6-7"') && html.includes('<span>Day first, like the page</span></span>'))
  assert.ok(html.indexOf('Last Question') < html.indexOf('Agent said'))
})

test('says when the question card was closed without an answer', () => {
  const html = view(samples.dismissed)
  assert.ok(html.includes('Last Question · closed without an answer · 1h ago'))
  assert.ok(!html.includes('class="a"'))
})

test('a question still waiting is shown as before, not the last answered one', () => {
  const html = view({ ...samples.answered, state: 'waiting', question: 'A new question?' })
  assert.ok(html.includes('Waiting on your answer'))
  assert.ok(!html.includes('Last Question'))
})

test('escapes questions and answers', () => {
  const html = view({
    ...samples.answered,
    asked: { state: 'answered', at: null, items: [{ question: '<b>q</b>', header: null, answer: '<i>a</i>' }] }
  })
  assert.ok(html.includes('&lt;b&gt;q&lt;/b&gt;') && html.includes('&lt;i&gt;a&lt;/i&gt;'))
  assert.ok(html.includes('>Last Question<'))
})

test('a switch clears the last answered question', () => {
  assert.equal(switching(samples.answered).asked, null)
})
