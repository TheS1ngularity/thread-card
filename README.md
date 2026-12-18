# Thread Card

**See what a chat thread was doing, without scrolling.**

Thread Card is a plugin for [Orca](https://github.com/stablyai/orca). If you run several agent
chats at once, you know the moment: you open a thread and scroll up and down to work out what
you asked, how far the agent got, and whether it is waiting for you. Thread Card puts that on
one compact card in the right sidebar. The card follows the thread you select.

![The Thread Card panel as a timeline: the state, the plan with a side track, the running tool and the last reply at the step in progress, earlier plans and the branch](docs/screenshot.png)

## What the card shows

The card is a timeline, read from top to bottom:

- **State, then title.** Working, needs you, or done, and for how long: "waiting 12m",
  "finished 1m ago". A bar under the title has one segment per step of the plan.
- **You asked.** Your newest message, folded to two lines; click it for the whole text and the
  messages before it.
- **The plan.** Each step of the plan is a point on the line: ticked when done, lit where the
  work is, with side tracks set in under the step they branched from.
- **Where the work is.** Under the step in progress hang the question the agent is waiting on,
  the tool it is running, and its newest reply. When the plan is finished, the line ends with
  "Finished" and that reply.
- **Your last answer.** Once you answer a question card, the newest one stays there with each
  question and what you answered: the option you picked or what you typed. A card you closed
  without answering says so.
- **Last error.** The error the latest turn ended on, when it did.
- **A ready-made next message.** Press a step and the message you would likely send next about
  it is copied to your clipboard. A small "Copied" mark shows in the top right corner.
- **Earlier plans.** The plans the thread worked through before the current one, folded away.
- **Workspace changes.** The branch, what it changed against the main branch, and how many
  uncommitted changes there are, with when the thread was started and last opened.

A long card scrolls inside the panel.

It works with any agent that Orca runs as a chat, on your machine or on a paired Orca. It uses
no AI model: everything on the card is read from what Orca and git already know.

## Install

Thread Card needs Orca 1.4.302 or newer.

In Orca, open **Settings → Plugins**, search for **Thread Card** and install it. Or from a
terminal:

```sh
orca plugin install TheS1ngularity/thread-card
```

Orca then asks you to approve what the plugin may do. See
[What you are approving](#what-you-are-approving) before you say yes. After that, open the
**Thread Card** panel in the right sidebar and select a chat thread.

## The plan needs a checklist

Orca's history says which tools an agent ran, but it holds no plan. So Thread Card takes the
plan from the agent's own words: it shows the newest Markdown checklist the agent wrote in a
reply.

```markdown
- [x] Add the export button
- [~] Write the CSV
  - [x] Fix the date format the export exposed
  - [ ] Check why totals differ from the screen
- [ ] Test an empty report
```

- `[x]` is done and `[ ]` is open. `[-]` (dropped) counts as closed.
- `[~]` is the step in progress. Without one, the first open step counts as in progress.
- An indented box is a side track: work that branched off the step above it.
- The count by the bar ("1 of 3 done") covers the steps of the plan, not the side tracks.
- A list needs at least two boxes. A checklist inside a code block is ignored.

When the agent repeats the list with more boxes ticked, the card follows. While the plan
still has open boxes, a new list from the agent is that plan updated, even when its steps are
reworded, added or dropped. Only once every box of the plan is ticked does a different list
start a new plan, and the finished one moves to **Earlier plans**. A list that shares at least
half of its steps with an earlier plan brings that plan back as the current one. The card
keeps the current plan and the five before it.

Agents do not write checklists unprompted. Add a line like this to your agent instructions
(`AGENTS.md`, `CLAUDE.md` or the like):

> When a task has three or more steps, write the plan as a Markdown checklist (`- [ ]` open,
> `- [~]` in progress, `- [x]` done), and repeat the updated checklist when a step is finished.
> When the work side-tracks from a step, add the side track as an indented box under that step.
> Work handed to a helper agent or running in the background is also an indented box under its
> step, ticked when it reports back.

Without a checklist the timeline goes straight from your message to the agent's reply, and the
rest of the card works as usual.

### Press a step to draft your next message

Pressing a step writes the message you would likely send next about it, from where the plan
stands:

- the step in progress: carry on, and say first where it stands;
- an open step: move on to it, and say first where the current one stands;
- a finished step: recap what was done and how it was checked.

The message is copied to your clipboard. Paste it into the chat, edit
it, and send it yourself. The messages are fixed templates filled in with the step's text.
Thread Card never sends anything to an agent.

## What you are approving

Orca asks you to approve two things.

**"Runs its own code in a separate Node.js process, with your user account's access."** This
is Orca's widest level, called `trusted-worker`. Thread Card needs it for one reason: Orca has
no plugin API that says which thread is selected, so the plugin has to read that from a file on
disk. Code at this level could do anything your account can do, so please read `src/` first. It
is about 2,400 lines of TypeScript with no dependencies.

**"Store data in the plugin's own storage folder."** Used to remember each thread's plan.

What the code does with that access:

| It reads | How | When |
| --- | --- | --- |
| Which thread is selected | Orca's own state file (`profile-state.db` in Orca's data folder), opened read-only and closed again | A few times a second while the panel is in view |
| The selected thread's recent history | Orca's CLI: `orca agent read` and `orca agent show` | Every few seconds while the agent works, less often when it rests |
| The thread's newest question card and your answers | Orca's own chat database (`agent-session-domain.db` in Orca's data folder), opened read-only for one lookup and closed again | With each read of the history |
| The four other threads of the workspace you opened most recently | The same two commands, one thread at a time | About every 90 seconds while the panel is in view, so a switch shows at once |
| The workspace's git changes | Local `git` (`rev-parse`, `diff --shortstat`, `status`) in the workspace folder | About every 15 seconds, for workspaces on this machine |

| It writes | What | When |
| --- | --- | --- |
| Your clipboard | The drafted message, through the system's own tool (`clip.exe`, `pbcopy`, or `wl-copy`, `xclip` or `xsel`) | Only when you press a step |
| Its own storage in Orca | The steps of the current plan and of up to five earlier plans, for up to 50 threads | When a thread shows a checklist |

What it does not do:

- It makes no network requests of its own. A thread on a paired Orca is read through Orca's
  CLI, over the connection Orca already has.
- It sends nothing to any agent and changes nothing in your threads.
- It stores no messages. The only text it keeps is the steps of plans, which come from the
  agent's checklists. Your answers are read, shown and kept in memory only. Cards are kept in memory and are gone when the plugin stops.
- It runs programs by their full path only: Orca's own CLI from inside the Orca app, and the
  `git` found on your PATH. A file named `git` inside a workspace is never run.
- Its git calls take no locks, so they do not get in the way of an agent's git, and git is
  told not to fetch (`GIT_NO_LAZY_FETCH`, which needs Git 2.45 or newer).

One thing to know about git: it is still git. If a workspace's repository config names filter
programs, git runs them when it compares files, exactly as it does when Orca or an agent runs
`git status` in that workspace. Thread Card adds no trust to a workspace beyond that, and
takes none away.

## Limits

- **The card follows a switch about a second and a half after the click.** Orca writes down
  the newly selected thread about 1.3 seconds after you click it (measured on Orca 1.4.302),
  and a plugin cannot see it sooner. Until then the card still shows the thread you left. Once
  it sees the switch, the card shows the new title with a loading view while it reads that
  thread again, usually about half a second, so nothing old is shown as current.
- **It depends on Orca's private state.** The selected thread comes from a file Orca keeps for
  its own use, not from a supported API. An Orca update can change that file's layout. The
  card then says it cannot tell which thread is selected. It does not guess.
- **Long turns.** Orca hands over the newest 100 entries of a thread. In a very long turn full
  of tool calls, your last message can fall outside that window and its row is left out. A
  plan that fell outside is shown as it was last seen.
- **Mid-turn text can arrive late.** What an agent wrote during a running turn can reach
  Orca's history with a delay, so a new checklist or reply may show a little later.
- **"Last opened" needs one switch.** It is known once the plugin has seen the thread while
  another one was selected. For the thread that is open when Orca starts, it is left out.
- **In a workspace on a paired Orca, the card cannot follow your clicks.** Orca keeps which
  chat is open in such a workspace on that machine, and the copy on this one can be a day old
  (measured on Orca 1.4.304), and so can its list of tabs. So there the card only says that it
  cannot follow your clicks.
- **Answers come from Orca's private chat store.** Orca's CLI gives a question's text but not
  your answer, so the answer is read from the database Orca keeps for its own use. An Orca
  update can change it; the card then shows no answer and keeps working. Answers show for chats
  on this machine only, not on a paired Orca, and only for question cards Orca itself shows.
- **Workspace changes are local only.** They are shown for workspaces on this machine, not
  for paired machines or WSL.
- **Chats only.** With a terminal or a file selected, the card says so.

## Tested on

Windows 11 with Orca 1.4.302 and 1.4.304, with Claude Code chats, on the local machine and on
a paired Orca. The paths for macOS and Linux are written and covered by unit tests, but nobody
has run the plugin there yet. If you do, please open an issue and say how it went.

## Troubleshooting

- **"Cannot tell which thread is selected".** Orca's state file could not be read, or its
  layout changed. The card shows the reason, with your home folder written as `~`. Please open
  an issue with that text and your Orca version.
- **"Could not read this thread".** The Orca CLI did not answer. The refresh button on the
  card tries again.
- **No steps on the timeline.** The agent has not written a checklist in this thread. See
  [The plan needs a checklist](#the-plan-needs-a-checklist).
- **Pressing a step says "Could not copy".** No clipboard tool was found. On Linux, install
  `wl-clipboard`, `xclip` or `xsel`. The message is still shown in the card.

## Develop

There is no build step and there are no dependencies. Orca loads the TypeScript as written.

```sh
git clone https://github.com/TheS1ngularity/thread-card
cd thread-card
orca plugin validate .
orca plugin test .         # unit tests, with made-up threads
orca plugin check .        # checks the manifest the way Orca loads it
orca plugin dev watch .    # loads this folder into Orca; Ctrl-C unloads it
```

Where things are:

- `src/selected-thread.ts` finds the selected thread in Orca's state.
- `src/history.ts` reads a thread's history with the Orca CLI and boils it down.
- `src/answers.ts` finds the newest question card and your answers in Orca's chat database.
- `src/git.ts` reads the workspace's changes with local git.
- `src/programs.ts` finds programs by their full path and tidies error texts.
- `src/plans.ts` keeps each thread's plans in the plugin's storage.
- `src/draft.ts` writes the next message for a pressed step; `src/clipboard.ts` copies it.
- `src/cards.ts` decides when to read again and remembers recent threads.
- `src/worker.ts` wires those together and answers the panel.
- `src/view.ts` draws the card as HTML; `src/panel.html` holds its styles and `src/panel.ts`
  talks to the worker. The panel follows Orca's light or dark theme.

Issues and pull requests are welcome. Please keep the plugin read-only towards threads and
free of network calls and dependencies, and add a test for what you change.

## Licence

MIT. See [LICENSE](LICENSE).
