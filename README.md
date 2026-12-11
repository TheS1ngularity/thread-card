# Thread Card

An [Orca](https://github.com/stablyai/orca) plugin for people who run several chat threads at once
and lose track of what each one was doing.

It adds one compact card to the right sidebar. The card describes the chat thread you have
selected and changes when you select another one:

- **Title and state**: working, needs you, or done, and for how long: "Waiting on you for 3h",
  "Finished 2d ago". Also when the thread was started and when you last had it open.
- **Last error**: the error the latest turn ended on, when it did.
- **Waiting on your answer**: the question the agent asked, when one is open.
- **Progress**: the plan the agent is working through, with what is done, current and next, and
  side tracks nested under the step they branched from. Press a step to get a ready-made next
  message about it.
- **You last asked**: your newest message, with the few before it one click away.
- **Agent last said**: the newest reply, one click away in full.
- **Running**: the tool the agent is using right now, while it works.
- **Workspace changes**: the branch, what it changed against the main branch, and how many files
  are not committed.

It works for any agent Orca runs as a chat, on this machine or on a paired Orca.

## Progress

Orca's history names the tools an agent ran but not a plan, so the steps come from the agent's
own words: Thread Card shows the newest Markdown checklist the agent wrote in a reply.

```markdown
- [x] Add the export button
- [~] Write the CSV
  - [x] Fix the date format the export exposed
  - [ ] Check why totals differ from the screen
- [ ] Test an empty report
```

`[x]` is done and `[ ]` is open. `[~]` marks the step in progress; without one, the first open
step counts as current. An indented box is a side track: work that branched off the step above
it. The count in the row ("1 of 3 done") covers the steps of the plan, not the side tracks. A
list needs at least two boxes, and a checklist inside a code block is ignored. When the agent
repeats the list with more boxes ticked, the card follows.

### Press a step to draft your next message

Pressing a step writes the message you would likely send next about it, from where the plan
stands: carry on with the step in progress, move on to an open one (and say where the current
one stands first), or recap a finished one. The message is copied to your clipboard and shown
in the card. Paste it into the chat, edit it, and send it yourself. Thread Card never sends
anything to an agent, and Orca gives plugins no way to fill in a chat's message box.

Agents do not write checklists unprompted. Add a line like this to your agent instructions
(`AGENTS.md`, `CLAUDE.md` or the like):

> When a task has three or more steps, write the plan as a Markdown checklist (`- [ ]` open,
> `- [~]` in progress, `- [x]` done), and repeat the updated checklist when a step is finished.
> When the work side-tracks from a step, add the side track as an indented box under that step.

Without a checklist the row is simply left out.

## What it reads, and what it does not do

Thread Card changes nothing in your threads, sends nothing to an agent, and makes no network
requests of its own. It writes two things:

- **Your clipboard**, and only when you press a step: it runs the system's own clipboard tool
  (`clip.exe`, `pbcopy`, or `wl-copy`, `xclip` or `xsel`).
- **Its own storage in Orca** (the `storage:own` capability): the steps of the plan of up to 50
  threads, so a plan survives a restart. Nothing else of a thread is stored.

To do its job it reads three things:

1. **Which thread is selected.** Orca has no plugin API for this yet, so the plugin opens the state
   file Orca keeps for its own use (`profile-state.db` in Orca's data folder), read-only, a few
   times a second while the panel is in view, and closes it again each time.
2. **That thread's recent history.** It runs Orca's own CLI, `orca agent read` and
   `orca agent show`, for the selected thread: every few seconds while the agent works, less
   often when it rests. So that a switch shows at once, it also reads ahead: the same two
   commands for the four other threads of the workspace you opened most recently, one at a
   time, about every 90 seconds while the panel is in view. Those cards stay in memory.
3. **The workspace's git changes.** For a workspace on this machine it runs local `git`
   (`rev-parse`, `diff --shortstat`, `status`) in the workspace folder, about every 15 seconds.
   It takes no git locks, never fetches, and turns off the programs a repository's config could
   make git run.

Because of step 1 it needs Orca's `trusted-worker` level: its code runs as a Node.js process with
your user account's access. The only capability it asks for is its own storage. The code is small; please read
`src/` before you approve it.

## Limits

- The selected thread comes from Orca's private state, not from a supported API. An Orca update
  can change that layout. The card then says it cannot tell which thread is selected. It does not
  guess.
- The card follows a switch about a second and a half after the click. Orca writes down the
  newly selected thread about 1.3 seconds after the click (measured on Orca 1.4.302), and a
  plugin cannot see it sooner. A thread that was not read ahead takes half a second more.
- Orca hands over the newest 100 entries of a thread. In a very long turn full of tool calls,
  your last message can fall outside that window and the row is left out.
- It shows chat threads. With a terminal or a file selected it says so.
- While an agent is in the middle of a turn, what it wrote can reach Orca's history with a
  delay. A new checklist or reply may only show up a little later, or when the turn ends.
- "Last opened" is known once the plugin has seen the thread while another one was selected.
  For the thread that is open when Orca starts, it is left out.
- Workspace changes are shown for workspaces on this machine, not for paired machines or WSL.
- A plan that has scrolled out of the newest 100 entries is shown as it was last seen: steps
  ticked off after that are not picked up until the agent repeats the checklist.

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
- `src/git.ts` reads the workspace's changes with local git.
- `src/draft.ts` writes the next message for a pressed step; `src/clipboard.ts` copies it.
- `src/plans.ts` keeps each thread's plan in the plugin's storage.
- `src/cards.ts` decides when to read again and remembers recent threads.
- `src/worker.ts` wires those together and answers the panel.
- `src/panel.tsx` draws the card with Orca's own components.

## Licence

MIT. See [LICENSE](LICENSE).
