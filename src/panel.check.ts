// `orca plugin check` renders the panel once per scenario. Each one answers `card.get` with a
// made-up card, so the check never reads a real thread.
import { defineCheck } from 'orca/testing'
import { samples } from './samples.ts'

export default defineCheck({
  done: { requests: { 'card.get': samples.done } },
  working: { requests: { 'card.get': samples.working } },
  question: { requests: { 'card.get': samples.question } },
  failed: { requests: { 'card.get': samples.failed } },
  loading: { requests: { 'card.get': samples.loading } },
  problem: { requests: { 'card.get': samples.problem } },
  noSteps: { requests: { 'card.get': samples.noSteps } },
  earlierPlans: { requests: { 'card.get': samples.earlierPlans } },
  sideTrack: { requests: { 'card.get': samples.sideTrack } },
  allDone: { requests: { 'card.get': samples.allDone } },
  notAChat: { requests: { 'card.get': samples.notAChat } },
  unreadable: { requests: { 'card.get': samples.unreadable } }
})
