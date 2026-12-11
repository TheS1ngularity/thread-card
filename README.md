# Thread Card

An [Orca](https://github.com/stablyai/orca) plugin for people who run several chat threads at once
and lose track of what each one was doing.

It adds one compact card to the right sidebar. The card describes the chat thread you have
selected and changes when you select another one:

- **Title and state**: working, needs you, or done.
- **Waiting on your answer**: the question the agent asked, when one is open.
- **Steps**: the plan the agent is working through, with what is done, current and next.
- **You last asked**: your newest message, with the few before it one click away.
- **Agent last said**: the newest reply, one click away in full.
- **Running**: the tool the agent is using right now, while it works.

It works for any agent Orca runs as a chat, on this machine or on a paired Orca.

## Steps

Orca's history names the tools an agent ran but not a plan, so the steps come from the agent's
own words: Thread Card shows the newest Markdown checklist the agent wrote in a reply.

```markdown
- [x] Add the export button
- [~] Write the CSV
- [ ] Test an empty report
```

`[x]` is done and `[ ]` is open. `[~]` marks the step in progress; without one, the first open
step counts as current. A list needs at least two boxes, and a checklist inside a code block is
ignored. When the agent repeats the list with more boxes ticked, the card follows.

Agents do not write checklists unprompted. Add a line like this to your agent instructions
(`AGENTS.md`, `CLAUDE.md` or the like):

> When a task has three or more steps, write the plan as a Markdown checklist (`- [ ]` open,
> `- [~]` in progress, `- [x]` done), and repeat the updated checklist when a step is finished.

Without a checklist the row is simply left out.

## What it reads, and what it does not do

Thread Card only reads. It changes nothing in your threads, sends nothing to an agent, and makes no
network requests of its own. It keeps the cards in memory and stores nothing.

To do its job it reads two things:

1. **Which thread is selected.** Orca has no plugin API for this yet, so the plugin opens the state
   file Orca keeps for its own use (`profile-state.db` in Orca's data folder), read-only, about
   once a second while the panel is in view, and closes it again each time.
2. **That thread's recent history.** It runs Orca's own CLI, `orca agent read`, for the selected
   thread only: every few seconds while the agent works, less often when it rests.

Because of step 1 it needs Orca's `trusted-worker` level: its code runs as a Node.js process with
your user account's access. It asks for no other capability. The code is small; please read
`src/` before you approve it.

## Limits

- The selected thread comes from Orca's private state, not from a supported API. An Orca update
  can change that layout. The card then says it cannot tell which thread is selected. It does not
  guess.
- Orca hands over the newest 100 entries of a thread. In a very long turn full of tool calls,
  your last message can fall outside that window and the row is left out.
- It shows chat threads. With a terminal or a file selected it says so.
- While an agent is in the middle of a turn, Orca reports its tool calls but not yet what it
  wrote in that turn. A new checklist or reply shows up when the turn ends.
- A plan that has scrolled out of the newest 100 entries is remembered only while the plugin
  keeps running.

## Develop

No build step: Orca loads the TypeScript as written.

```sh
orca plugin validate .
orca plugin test .         # unit tests, with made-up threads
orca plugin check .        # renders the panel in each state of src/panel.check.ts
orca plugin dev watch .    # loads this folder into Orca; Ctrl-C unloads it
```

Where things are:

- `src/selected-thread.ts` finds the selected thread in Orca's state.
- `src/history.ts` reads a thread's history with the Orca CLI and boils it down.
- `src/cards.ts` decides when to read again and remembers recent threads.
- `src/worker.ts` wires those together and answers the panel.
- `src/panel.tsx` draws the card with Orca's own components.

## Licence

MIT. See [LICENSE](LICENSE).
