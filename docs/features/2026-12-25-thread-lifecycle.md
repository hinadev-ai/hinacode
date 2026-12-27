# Thread lifecycle and stop reports

Date: 2026-12-25

Status: accepted. Steps 1 to 4 of the plan are built. Line numbers are from 09c36e845 with step 1 applied.

## Problem

A developer hands work to a project and walks away. The project's coordinator starts threads and waits to hear from them. Today it does not hear that a thread was interrupted, and it reads a failed turn as "ended its turn". After a restart the project sits still and nobody says so.

A watched pull request has the opposite problem. Every commit that fails CI wakes the thread again, so a thread that cannot fix the failure keeps trying, and the developer is never told.

Both come from the same gap. A thread's row says that it is idle, but not why. Each reader works the reason out alone, from memory that a restart erases.

## User flow

1. HinaCode restarts while three of a project's threads work. The coordinator gets one message that lists the three.
2. A thread's turn fails. The coordinator gets "failed", not "ended its turn".
3. The developer presses Stop on a thread. The coordinator hears nothing, also when HinaCode crashes right after the press. If the coordinator later tries to send that thread work, the tool refuses and says that the user stopped it.
4. CI fails on three runs in a row. The thread stops trying. The developer gets a notification that names the pull request and the check, and the thread is under Needs you. Writing to the thread starts the count again.

## Today

### What changes a thread's status

"Announced" means the change reaches `Threads.writes`, the in-process stream that the coordinator reports read. "Pushed" means `thread.updated` goes to windows, phones and other machines. They are separate calls.

| Change                                             | Where                                             | Announced                           | Pushed        |
| -------------------------------------------------- | ------------------------------------------------- | ----------------------------------- | ------------- |
| Turn starts from a message                         | `AgentRunner.ts:1491`                             | yes, before the transaction commits | yes           |
| Turn starts from the agent's own wake              | `AgentRunner.ts:2037`                             | yes                                 | yes           |
| Turn completes, fails, hits a limit, asks, resumes | `turnState.ts:27-45` through `AgentRunner.ts:928` | yes                                 | yes           |
| Turn ends without a final event, or on quit        | `AgentRunner.ts:1111-1116`                        | yes                                 | yes           |
| Crash, seen at the next start                      | `Threads.ts:1414`, called at `AgentRunner.ts:625` | **no**                              | **no**        |
| A limit is lifted by changing account              | `AgentRunner.ts:1829`                             | yes                                 | yes           |
| A limit is lifted by changing agent                | `Threads.ts:801`                                  | yes                                 | by the caller |
| Rewind                                             | `Threads.ts:1037-1138`                            | yes                                 | by the caller |
| Draft becomes a thread                             | `Threads.ts:603`                                  | **no**                              | by the caller |
| Archive                                            | `Threads.ts:1199`                                 | **no**                              | by the caller |
| Unarchive                                          | `Threads.ts:1283`                                 | yes                                 | by the caller |
| Settle and reopen (`settled_at`, not status)       | `Threads.ts:805`                                  | yes                                 | by the caller |

About 30 places push `thread.updated` by hand after a write.

### What reacts

| Reaction                             | Where                                | Reads                                                         |
| ------------------------------------ | ------------------------------------ | ------------------------------------------------------------- |
| Tell the coordinator                 | `ProjectWorkers.ts:111-115`          | `Threads.writes`, pushes from other machines, a map in memory |
| Desktop notification and unread mark | `threadNotifications.ts:140`, `:171` | `turn_completed`, `turn_failed` and similar transcript events |
| Phone notification and unread mark   | `notifier.tsx:49`, `:76`             | the same transcript events                                    |
| `hinacode` CLI exit code             | `outcome.ts:15`                      | the same transcript events                                    |
| Sidebar, Needs you, tray, dock badge | `threadStatus.ts:38`, `:51`, `:79`   | the row, plus the unread mark each device keeps for itself    |
| Pull request watcher                 | `PullRequestWatcher.ts:17`, `:40`    | the row, once a minute                                        |
| Resume at reset, scheduled messages  | `AgentRunner.ts:2018`                | `Threads.writes` as a timer hint, then the rows               |
| Auto-settle and archive              | `Settle.ts:37-54`                    | the rows, in a sweep                                          |
| Routines                             | `Routines.ts:411`                    | the row, when the next run is due                             |

The readers of the row are correct after a restart. The readers of events are not.

### Where it goes wrong

| Case                                                                                         | Result               | Why                                                                                                  |
| -------------------------------------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------- |
| Restart during a turn                                                                        | lost                 | `interrupted` is not in `workerStops` (`ProjectWorkers.ts:12`), and the crash path announces nothing |
| Quit or crash after a stop, before the report                                                | lost                 | The report waits in memory for the coordinator's turn to end (`:88`). Nothing looks again at start   |
| Agent dies while it waits for an answer                                                      | lost                 | Only a change from `running` counts (`:114`)                                                         |
| Failed turn                                                                                  | wrong text           | `turn_failed` and `turn_completed` both become `idle` (`turnState.ts:37-39`)                         |
| User stops a thread on another machine                                                       | reported             | `wasInterrupted` is asked only for local threads (`ProjectWorkers.ts:81`)                            |
| User stops a thread, HinaCode restarts, the project is resumed                               | reported             | `wasInterrupted` is a set in memory (`AgentRunner.ts:599`)                                           |
| Crash between Stop and the end of the turn                                                   | shown as Interrupted | The press is not saved, so the next start cannot tell                                                |
| User stops the coordinator while threads work                                                | it starts again      | Its status is `idle`, so the next report opens a new turn                                            |
| A stop already told, then a message is scheduled on that thread, then its machine reconnects | doubled              | The message id holds `updatedAt` (`ProjectWorkers.ts:97`), which most writes move                    |
| Phone or window was away when a turn failed                                                  | devices disagree     | The unread mark comes from an event that device never got                                            |

A quit closes the reports before it cuts the turns, so nothing goes out on the way down. When another machine goes away its threads keep running. On reconnect its list is read again (`ProjectWorkers.ts:151`). That finds a stop only if the thread was last seen running, or if the stop is newer than the coordinator's last change. It never finds an interrupted thread.

## Design

### Lifecycle

| State                                           | Stored as                                                                 | Coordinator hears |
| ----------------------------------------------- | ------------------------------------------------------------------------- | ----------------- |
| Running                                         | `status = running`                                                        | no                |
| Waiting, for an approval, an answer or a secret | `status = awaiting_approval`, reason `waiting`                            | yes               |
| Limited                                         | `status = limited`, reason `limited`                                      | yes               |
| Finished                                        | `status = idle`, reason `finished`                                        | yes               |
| Failed                                          | `status = idle`, reason `failed`                                          | yes               |
| Stopped                                         | `status = idle`, reason `stopped`, and who pressed it                     | no                |
| Interrupted                                     | `status = interrupted`, reason `interrupted`                              | yes               |
| Idle                                            | `status = idle`, no reason: new, rewound, unarchived or moved off a limit | no                |
| Draft, Archived                                 | `status`                                                                  | no                |
| Settled                                         | `settled_at`, beside the state                                            | see Delivery      |

The state is derived from status and reason. Two decisions follow from what reacts today:

- **No new status value.** Phones and other machines check `status` against a fixed list, so a new value would stop an older app from loading any thread.
- **Approval, answer and secret stay one state.** The coordinator treats them alike. Notifications tell them apart, and already get the request itself, with the question in it.

| From                                  | To                                                       |
| ------------------------------------- | -------------------------------------------------------- |
| Draft                                 | Idle, Running                                            |
| Running                               | Waiting, Finished, Failed, Limited, Stopped, Interrupted |
| Waiting                               | Running, Finished, Failed, Limited, Stopped, Interrupted |
| Finished                              | Running, Failed, Idle, Archived                          |
| Failed, Stopped, Limited, Interrupted | Running, Idle, Archived                                  |
| Idle                                  | Running, Archived                                        |
| Archived                              | Running, Idle                                            |

A draft becomes Idle when a message is scheduled on it, and also while its first turn waits for the worktree. A turn can finish while Waiting when the question came from a background sub-agent. An agent can also report a failure just after it finished; the failure wins and gets a new number. A failure after a usage limit changes nothing.

Any state except Running and Waiting can also be deleted. Once Stop is pressed, the turn can only end as Stopped, whatever the agent reports and also across a crash. If a usage limit ends that turn, `status` is `limited` and the reason is `stopped`, which reads as Stopped.

### Data

```sql
ALTER TABLE thread ADD COLUMN last_stop TEXT; -- JSON, null for a thread that has not stopped since the update
--   seq      a number that grows with every stop
--   reason   finished | failed | limited | interrupted | stopped | waiting | null
--   askedBy  "user", "thread:<id>" or "app:<id>", from the press until the next turn
--   failures turns in a row that failed or were interrupted, left out when 0

CREATE TABLE worker_report (
  thread_id      TEXT PRIMARY KEY, -- no foreign key: the thread can be on another machine
  project_id     TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  author_id      TEXT NOT NULL,    -- the conversation that started the thread
  environment_id TEXT,             -- the machine that runs the thread, null for this one
  stop_seq       INTEGER NOT NULL, -- the last stop claimed for a report
  line           TEXT NOT NULL,    -- what the message says about it, for a machine that goes away before it is sent
  message_id     TEXT NOT NULL,    -- shared by every stop in one message
  sent_at        TEXT              -- null until the message is in the transcript
);
```

`Thread` gains one optional field with the same shape, `lastStop: { seq, reason, askedBy, askedAt, failures }`. The values change together, so they are one column. `seq` is `max(previous + 1, current time in ms)`. It grows with every stop, also when the clock goes back, and it can be compared with the `updatedAt` that an older machine sends instead.

A press is saved before the agent is told to stop, which can take seconds. A press can also arrive while a turn is starting. The runner then stops the start at once, remembers the press, and saves it as soon as the row says `running`. The write of `running` clears the press left from the turn before. If the start is stopped before the row says `running`, for example while its worktree is prepared, the press is saved on the resting row.

An agent can open a turn by itself, for example when a background shell ends. The user did not write, so a pressed Stop stays through that turn, and it ends as Stopped too. Queued messages stay in the queue as well. A message the user sends into such a turn lifts the Stop. A press by the user replaces an earlier one by an agent.

A rewind, a move off a limit and archiving clear only the reason. Who pressed Stop and the count of failures stay until the next turn, so none of them is a way around the user's Stop.

`Threads.adopt`, which brings a thread home from a retired sandbox, keeps the number. It turns a limited or interrupted thread into an idle one, so it keeps the reason only of a thread that was already idle.

A change outside the table is saved and logged as a warning. Refusing it would leave the thread stuck as Running, which is worse for the user than a wrong word.

**Reset.** `/reset` moves the conversation into a new archived thread and keeps the live one. It has no event of its own, because nothing would react to it. For this record it is the user's Stop, if a turn was running, followed by a move to Idle. The reason and the count of failures are cleared, the number stays and keeps growing, and the coordinator is not told. If the reset stopped a turn, reports stay on hold until the user writes, as after any Stop. `askedBy` then says `reset`, because messages for the new conversation were not written before a Stop of it. The archived copy has no reason.

### Do we need an event bus?

No. A general bus, with topics, a log and replay, is more than this needs. Every reaction asks "why is this thread at rest, and did I already handle it?" The row can answer the first half once it holds the reason. A number per consumer answers the second.

So the row is the record, and the event is a hint to look at it. We make the publisher we have, `Threads.writes`, the only one.

| Question             | Answer                                                                                                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typed events         | `ThreadChange = { before: Thread, after: Thread }`. A pure `nextStop(before, change)` in `src/shared/threadLifecycle.ts` returns the next status and reason, and logs a pair outside the table |
| Who may publish      | `Threads.ts` only. Every status write goes through one function there, which also pushes `thread.updated`. A lint rule rejects that push elsewhere                                             |
| Same transaction?    | Status, reason and number are one `UPDATE`. There is no event row. The hint goes out after the commit; today a turn's start is announced before it                                             |
| Survives a restart   | The reason, the number, a pressed Stop, and which stops were claimed and sent                                                                                                                  |
| May be lost          | The hint. Each consumer that must not miss a stop also looks at the rows when it starts                                                                                                        |
| Order                | One writer per row and a growing number. A consumer ignores a number it has passed, so an old list from a sleeping sandbox does no harm                                                        |
| Slow consumer        | It has its own subscription and holds nobody up. It reads the current row, so it skips states that are over                                                                                    |
| Consumer that throws | It logs, and the next hint or start tries again. The claim is saved, so the retry has the same message id                                                                                      |
| Duplicates           | Dropped by thread and number, then by message id                                                                                                                                               |

An outbox table of events was the main alternative. It would also store stops that no longer matter, such as a question answered before the coordinator was free, and each consumer would have to filter them. It becomes worth it when something needs the full history of a thread.

### Delivery to coordinators

A report goes to the conversation that started the thread. A project can have several, because each Slack or Telegram conversation is one. If that conversation is archived or deleted, the newest one gets the report. A deleted author counts as a conversation unless HinaCode knows it as a thread of the project, from an earlier report or from another machine's list. "Coordinator" below means that conversation, and each one is held on its own.

One sweep per project, one at a time, a quarter of a second after the change that asked for it. Threads that stop together, for example when another machine quits, then share a message. It runs when an owned thread changes, the coordinator comes to rest, the project is resumed, a machine connects, and HinaCode starts.

1. If the project is on hold or the coordinator is not at rest, do nothing. At rest means idle, with no pressed Stop left from its last turn. The change that ends this runs the sweep again.
2. Read the owned threads. Take every one with a reportable stop newer than its `worker_report`.
3. Save their numbers and lines under one new message id, in one transaction.
4. Read the rows again and drop every claim whose thread works again, has a newer number, or was stopped or put away. If its machine's list has not been read since HinaCode started, use the line saved with the claim. If the runner holds the thread for a queued message, keep the whole claim and look again a second later. Send one message with one line per thread left. As it stores the message, `steerWhen` checks once more that the project is not on hold and that the coordinator is idle or running, not stopped, limited or waiting. It may be running by then, because the user wrote to it, and the message joins that turn.
5. Set `sent_at` for the whole claim when the message was stored, or when step 4 left nothing to send. If `steerWhen` declined, leave it empty, and a later sweep tries the same claim again. If one conversation cannot take its report, the others still get theirs, and that one is tried again after 30 seconds. A sweep that fails as a whole also runs again after 30 seconds.

A thread on which Stop was pressed is not reported from the moment of the press, also while it still waits for an answer. Steps 2 and 4 both check `askedBy`.

If HinaCode dies after step 3, the next sweep finds the claim without `sent_at`. It checks whether that message id is in the transcript or the queue, and sends only if it is not.

| Thread                                            | Coordinator hears                                                                                                                                                      |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Interrupted                                       | "was interrupted by a restart"                                                                                                                                         |
| Failed                                            | "failed"                                                                                                                                                               |
| Finished                                          | "ended its turn", unless the runner still holds the thread for a queued message. If that message cannot start, the runner announces the row again and the stop is told |
| Waiting                                           | "waits for an approval or an answer", if it still does                                                                                                                 |
| Limited                                           | "hit its usage limit", if it still is                                                                                                                                  |
| Stopped, by the user or by the coordinator itself | nothing                                                                                                                                                                |
| Settled                                           | Finished and Failed are still told, because a thread can settle itself as its last step. Interrupted and Limited are not, because someone put them away                |
| Archived or deleted                               | nothing                                                                                                                                                                |

| Situation                                    | What happens                                                                                                                                                                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Restart cuts many threads                    | They change in one statement before the first sweep, so there is one message. Another machine's restart gives one more                                                                                    |
| Coordinator is busy                          | Stops collect and arrive together when its turn ends                                                                                                                                                      |
| Coordinator was interrupted too              | The report waits until the user continues it or writes to it. Its row is under Needs you. This keeps the rule that an interrupted conversation does not start on its own                                  |
| The user pressed Stop on the coordinator     | The report waits until the user writes to it. Archiving the stopped conversation also ends the wait, and a new one gets the report.                                                                       |
| Coordinator is limited or waits for the user | The report waits                                                                                                                                                                                          |
| Project is paused or archived                | The report waits, across restarts too, and comes as one message on resume                                                                                                                                 |
| Conversation was reset                       | A new conversation gets the report, as today                                                                                                                                                              |
| Paired machine goes away                     | Nothing is sent, because its threads may still work. The sweep asks connected machines and sleeping sandboxes only, never the list remembered for one that is offline. On reconnect it reads the new list |
| Sandbox goes to sleep                        | The sweep reads the list kept from before it slept                                                                                                                                                        |

A thread on another machine is known from its last `thread.updated` push, and its machine's list is read again on every connect, and after 30 seconds if the read failed. An older machine sends no number, so its `updatedAt` counts from when the thread entered its state. Otherwise every message queued on a waiting thread would report it again.

**Stop before the turn runs.** The start registers itself before it reads the free memory and prepares the worktree. A Stop during either step cancels the start, and the row records who pressed it. The same goes for a race while it reads the memory. If the turn before had finished and the coordinator was not told yet, it still is.

**Which Stop.** `askedAt` is the time of the press. `seq` cannot identify it, because it changes when the turn ends. A turn that the agent then opens by itself keeps it, so an older client's message from after the only Stop still passes. `askedAt` stays through that turn and through `/reset`, until the user's next turn. While a pressed Stop takes effect, `askedAt` is not below `seq`. A turn the agent opens by itself afterwards starts with a higher `seq`, so the two can be told apart. The press is sent to every client at once. A message carries the `askedAt` its author saw, and `userAsked` compares with it for a thread the user stopped. A message that arrives while the stopped turn is still ending is accepted and waits in the queue. One that arrives while the agent opens a turn by itself lifts the Stop as soon as that turn is open.

**Answers count too.** Answering a question of the agent is the user writing. The app keeps the time of the last answer per conversation in memory only. After a restart the user has to answer or write again.

**Messages that waited offline.** The outbox puts the time you pressed Send into the message id. A message written before a Stop asks before it runs, also when the agent has opened a turn by itself since. One written after it lifts the Stop, like a direct message. For `userAsked` the server takes the time in the id, or the time of arrival if that is earlier, so a client whose clock is fast cannot write in the future. A client whose clock is slow may have to write again. A repeated delivery changes nothing.

**Work the user stopped.** `list_threads` and `read_thread` show "stopped by the user". `send_to_thread` and `manage_thread` refuse to start such a thread unless the call says `userAsked: true` and the user wrote in the calling conversation after the thread stopped. While the Stop still takes effect, the call is refused with that reason. Once it is over, an accepted call lifts it, also when the agent has opened a turn by itself. The app compares the time of the stop with the time in the message id. The user's own messages get an id `user-<time written>-<uuid>` where they enter the app, also from the phone and from an allowed sender on Slack or Telegram. GitHub and Linear requests do not count, because an agent can post there with the user's own account. Such a request still starts its own conversation and lifts a Stop there, like any allowed sender's. The prompt of a race and a comment on an artifact do not count yet either. A message or answer from a window, phone or browser counts only when the call carries `byUser` or comes from an older phone, which the server recognizes. `byUser` is the mark that also guards [user-only approvals](2026-12-24-projects.md). The server refuses such an id on any other call. A missing `by` is not enough, because an agent's shell can leave it out. Every other message has no such id, so reports, pull request news, routine runs, peer messages and messages from agents do not count. This does not prove that the user meant that thread. A message about something else also passes, so the tool description tells the agent to use the claim only when the user asked for that thread. For a thread on another machine the times come from two clocks, so a clock that is wrong shifts the comparison. A message from the `hinacode` command line, from a desktop or web app older than `byUser`, or from an app that still sends waiting messages with a plain id, does not support `userAsked`. The command line can still start or stop a thread directly, as it can change other settings, because `by` only records who the caller says it is. It can also turn on resume at reset. An agent that pairs a client of its own, or edits the database here or in a sandbox whose thread moves back, can pass as the user. A message that an agent scheduled is held back too when it is due, and shows why; the user can still send it. The machine that runs the thread checks this again, because the caller's list can be old. A connected app has no guard, because the user directs it. Threads the coordinator stopped itself have no such guard, because its instructions tell it to stop and redirect them.

**Continuing interrupted work.** The report names the interrupted threads, and the coordinator decides. Both `manage_thread` with `continue` and `send_to_thread` start an interrupted thread only when it belongs to the project, on this machine and on others, unless the user asked. Its instructions say to check what already took effect before it continues work that publishes, deploys, merges, deletes or sends.

**No endless restarts.** This is the CI rule again: two tries, and the third failure goes to the user. `failures` counts turns in a row that failed or were interrupted. At three, `send_to_thread` and `manage_thread` refuse to start the thread, and tell the agent to report to the user. A turn that finishes sets the count back to 0, and so does the user writing to the thread or pressing Continue. A usage limit or a Stop leaves it as it is. A thread that crashes HinaCode on every try is therefore started three times and then left alone.

**Reports on hold.** While the conversation is stopped, the project bar says "Reports on hold until you write", next to where it says Paused. The phone shows neither, because it has no place for a project's state yet. A message from another project is refused during the hold, as it is while the project is paused. It is also refused when the conversation was interrupted or keeps failing. News of a watched pull request waits too. A routine still runs on its schedule or when the user presses Run, and its turn ends the hold. An agent's `run_routine` is refused until the user presses Run or writes there. The agent cannot claim that the user asked.

### CI limit

A **round** is one run of the checks on one commit. The watch stores `ci: { failed, head, told, askedRerun }` in its existing JSON, where `told` holds the name and URL of each job already reported. `readCi` in `pullRequestWatch.ts` is the only place that decides what a run means.

- The first code failure in a round adds one to `failed` and wakes the thread at once. Waiting for the slowest job can cost up to 60 minutes here, the longest job timeout.
- A check that fails later in the same round is told too and does not count again. Otherwise lint, unit and e2e failing on one commit would use up the limit.
- The third failed round in a row goes to the user and not to the thread. The thread gets two tries to fix it, after the first and after the second failure.
- `failed` is stored before the thread is woken, so a crash between the two cannot hide a round. The same write empties `told` for a new round, so a crash cannot count it twice. The failing jobs are added to `told` only after the wake, so a crash cannot lose them. While the thread waits for the user or a limit, no round is opened, but a passing run still resets the count.
- A reset gives the watch a new `generation`. `updateWatch` already drops writes from an older one, so a poll that is under way cannot bring the old count back.

| Event                                                   | Effect on the count                                                                                                                                    |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| All checks pass                                         | Back to 0, and the thread is told                                                                                                                      |
| The user writes to the thread                           | Back to 0. A failure held back at the limit is then told as round one. Below the limit, a failure the thread already knows is not repeated             |
| The thread watches the same pull request again          | None. A failure it already knows is not repeated, or a thread that watches again after every wake would never stop                                     |
| The coordinator writes to the thread                    | None, or a coordinator could keep a hopeless loop going                                                                                                |
| New commit, by anyone                                   | None by itself. If it passes, 0. If it fails at the limit, the thread stays quiet. GitHub shows the thread's pushes and the user's as the same account |
| Rerun that fails again                                  | One more round                                                                                                                                         |
| Job cancelled, for a newer push or for lack of a runner | None. It neither counts nor resets                                                                                                                     |

A rerun is a check already told in this round that fails again under another URL. GitHub gives each rerun a new job, which I checked on three runs. Today only the name is compared, so a rerun that fails again between two polls is never reported.

`GitHub.ts:634` counts `CANCELLED` as failing. In the last 40 failed runs of this repository, all 44 cancelled jobs had no runner and no steps, and all 8 failed jobs had both. `CheckRun` gains an optional `cancelled: true`, for GitLab's `canceled` too. Its `status` stays `failing`, so the UI and older apps do not change. When a run is over and only cancelled jobs are left, the thread is told once per commit to rerun them and not to change code.

At the limit only failing checks go quiet. A review, a comment or a conflict still wakes the thread, because it is new input. The cap of 25 wakes stays as a last resort.

Which message is the user's is decided in `rpc.ts`. A message from an agent on this machine does not pass through it, and one from another machine carries `by`.

The user is told through an optional `alert` on `thread.pullRequests`, in the same write that stores the third failure. There is no second rule for Needs you. `pullRequestAttention` in `threadStatus.ts` already puts an idle thread with failing checks there, on desktop and phone, so a missed notification still leaves the row.

### When a watch ends

A watch also ends after 25 wakes, or after the pull request could not be read 15 times in a row. Today only the thread is told. The user now gets a notification with the reason too. A merged or closed pull request ends the watch without one, and so does **Stop watching**.

## Compatibility

- **No new push event type.** A phone or paired machine that cannot decode a frame ends the connection (`clientSession.ts`), so a new type would cut off every older client. New data travels as optional fields on events they know.
- **Older phone or desktop.** Unknown fields are dropped when a thread or watch is decoded. At the CI limit it shows failing checks as today, but no notification. Writing to the thread works.
- **Phone or desktop from before `askedAt` was used.** It names a Stop by its `seq`. The server accepts that number once the stopped turn has ended. Until then `seq` still belongs to the stop before, so such a message is accepted only while the turn is ending, and waits in the queue.
- **Newer phone or desktop, older machine.** Without `lastStop`, notifications and unread marks keep using the transcript events.
- **Older machine, newer coordinator.** It sends no `lastStop`. The sweep takes the reason from the status, and the number from `turnEndedAt` for an idle or limited thread and `updatedAt` for the rest. Without `turnEndedAt`, an idle thread has not stopped yet. An interrupted thread is reported, except when the restart cut it while it waited for an answer that was already reported, because that machine does not change `updatedAt` then. A failed turn and a hand-stopped one still read as "ended its turn", because that machine does not say.
- **Newer machine, older coordinator.** As today.
- **Calls from another machine.** `threads.interrupt`, `send`, `steer`, `queue` and `continue` gain an optional `by`. An older machine sends no `failures`, so the limit on restarts starts to work there when it is updated. Without it the call counts as the user's. An older coordinator can therefore still restart a stopped thread on a newer machine, or reset its CI count, until it is updated.
- **Message format.** One line per thread, in today's format, under a `bot-worker-` id. `coordinatorEvents.ts` reads several lines and the new words for the desktop and the phone. An older window shows the text as it is.
- **Migration.** Two, both additive: the `last_stop` column, then `worker_report`. Existing threads have no reason, and a stop from before `worker_report` was created counts as told, so an update reports nothing from the past. The CI count needs none. Numbers are picked at merge, because other open pull requests add migrations too.

## Model

| Spec                                  | Checks                                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `specs/ThreadLifecycle.tla`, extended | The transition table, and that the reason always fits the status                                       |
| `specs/ThreadReports.tla`, new        | Stops, restarts at any step, and delivery. Every thread step in it must be a step of `ThreadLifecycle` |
| `specs/CiLimit.tla`, new              | Rounds, reruns, cancelled jobs, a crash during a wake, and the limit                                   |

TLC found two holes in earlier drafts of this design:

- A thread asked a question and the user pressed Stop. The coordinator was still told that it waits. A pressed Stop now silences the thread at once.
- A rerun that failed again between two polls was never heard. Jobs are now told apart by URL.

It also confirms why the press has to be saved: with Stop only in memory, a crash before the turn ends turns Stopped into Interrupted, and the coordinator is told.

It has one conversation per project. It leaves out the limit on restarts, which `threadLifecycle.test.ts` covers, a failure reported after the turn finished, archiving, reopening, queued messages, a Stop pressed while a turn is starting, a reset conversation, how long a read of GitHub takes, reviews and comments, the note about cancelled jobs, and older machines. It assumes that a sweep's transaction is atomic and that the user in the end restarts the app, resumes the project and continues the coordinator. It has at most two threads, and the runs with another machine leave questions to the config with one thread.

To keep code and model together, `threadLifecycle.test.ts` reads the `Transitions` set from `ThreadLifecycle.tla` and compares it with the table in `threadLifecycle.ts`. The counterexamples become integration tests with the same steps. A change to either protocol changes its spec in the same pull request, as `specs/README.md` already asks.

## Decisions

The user settled both questions this design had left open.

1. **A coordinator may continue interrupted threads by itself after a restart.** Only threads of its own project, only interrupted ones, and never one the user stopped. HinaCode itself still resumes nothing. If the coordinator was interrupted too, it waits for the user.
2. **Stop on the coordinator holds reports until the user writes to it again.** Nothing is lost meanwhile. The project says in one line that reports are on hold, so a forgotten Stop does not look like a broken project.

## Plan

Sizes are lines with tests.

| #   | Pull request                                                                                      | Size                  | Useful alone because                                                                                                |
| --- | ------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 1   | Worker instructions: say what was not checked                                                     | 5                     | Handoffs become honest about gaps                                                                                   |
| 2   | CI limit, with cancelled jobs and reruns                                                          | 350                   | Approved change. No migration, and depends on nothing                                                               |
| 3   | Store why a thread stopped, with the transition table and a saved Stop                            | 400                   | `list_threads`, `read_thread` and the CLI show failed and stopped. A crash no longer turns Stopped into Interrupted |
| 4   | Report interrupted and failed threads through `worker_report`, with the guard for stopped threads | 500                   | Approved change                                                                                                     |
| 5   | `Threads.ts` as the only publisher of `thread.updated`, with the lint rule                        | 300, mostly deletions | No status change can go unannounced                                                                                 |
| 6   | Notifications and unread marks from `lastStop`, on desktop and phone                              | 350                   | Devices agree, also after being away                                                                                |

Number 1 adds this line to `projectInstructions.ts:51-65`: "Say what you did not check and why, so the coordinator does not take it as verified."

Number 4 also changes the coordinator's instructions, which today promise a message only for finished, waiting and limited threads (`:103`).

## Out of scope

- A general event bus, an event log or replay. Nothing needs a thread's history.
- Resuming threads after a restart without the coordinator or the user.
- Events for routines. They need the status when the next run is due, and read it then.
- Rerunning cancelled jobs from HinaCode itself.
- A limit the user can set. It is a constant until someone needs another number.

## Known limits

What Stop can miss:

- A sub-agent or background task that starts while the others are being stopped. The same goes for late work when the turn ends by itself and the user writes before its sub-agents have stopped.
- Work of a turn the agent opens just after a Stop on a resting thread. Settling the thread can stop that turn's monitor.
- A wakeup that was pending when Stop came late in a start. An old one can also cancel the wakeup of a newer turn.
- A message steered into Claude just before Stop still runs when the installed Claude Code cannot cancel queued messages. Otherwise it goes back to the front of the queue, or stays in the archived conversation when `/reset` stopped the turn. The message that opened the turn goes back too when Claude was still starting. One that Claude had already read stays in the transcript, and its turn is stopped. One that Claude reads in the same moment can be in its session and in the queue.

What a Stop does not record:

- A Stop while the next queued message is picked, or during a file upload, holds the message but is not saved on the thread.
- A note from the memory guard can start a turn just as a stopped one ends, and that clears the Stop.
- A message written while a settle or a reset holds the thread, just before the agent opens a turn by itself, does not lift the Stop. It waits in the queue.
- A second Stop on a resting thread can interrupt the next message.
- When a Stop cancels a start, `seq` stays as it was. An older client's message that carries that number passes. If the agent then opens a turn by itself, that number is outdated and the message fails as stopped, also after a crash during such a turn. The user can send it again.
- After the clock was set back, `askedAt` can be ahead of it. Until the clock catches up, an agent cannot use `userAsked` for that thread. The user can still write to it.

Elsewhere:

- A thread that was deleted before HinaCode reported any stop of it still counts as a conversation. Stops of the threads it started are then told to the newest conversation. To know better, HinaCode would have to store who the author was.
- The same can happen just after another machine connects, when a push arrives before its list of threads.
- Send now from a window older than the server sends a queued message under a new id, as the user's own words.
- Deleting a thread can wait for a turn that has just started.
- Messages stored before the update do not count as the user writing.
- An older machine can repeat one "waits for an approval or an answer" after a restart.

## Verification

- `pnpm check:specs` for the models.
- `ProjectWorkers.integration.test.ts`: a restart with three cut threads gives one message; a crash after the claim and after the send gives one message; Stop then a crash gives none; a paused project hears once on resume, across a restart; an interrupted coordinator hears after Continue.
- `crossMachine.integration.test.ts`: the same for a machine that restarts, one that goes away and comes back, and one without `lastStop`.
- `PullRequestWatcher.integration.test.ts`: three failed rounds, a rerun between polls, cancelled jobs, and each reset.
- In the real app: kill HinaCode with three project threads running, start it, and see one message in the conversation.
