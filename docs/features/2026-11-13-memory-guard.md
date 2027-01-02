# Memory guard

Date: 2026-11-13

## Problem

A developer runs many threads on one machine, and every agent starts tools that hold memory: test runners, type checkers, dev servers. When the machine runs short, Linux does not stop the one tool that caused it. It stops everything.

On 2026-11-10 a cloud ran 24 magpie threads. `systemd-oomd` saw memory pressure on `app.slice` above 50% for 20 seconds and killed `hinacode-cloud.service` whole: the daemon, every agent and every tool. Half the swap was still free. All 24 turns were lost, and after the restart no transcript said why.

The kernel's OOM killer ends the same way. It kills one process, and a systemd unit with the default `OOMPolicy=stop` then stops the rest of the unit.

## User flow

1. There is nothing to turn on. The developer runs threads as usual.
2. When the machine runs short of memory, HinaCode kills one process, the largest one in the thread that holds the most. The turn keeps running, and a message in the thread tells the agent and the developer why the command died:

   > HinaCode stopped `python3 bench.py` to free memory. This machine was stalled waiting on memory, and the process held 12.9 GB. Everything else in this thread is still running. If you need the command again, make it use less memory first.

3. If the machine is still short five seconds later, or no single process holds enough, HinaCode stops the heaviest thread whole. Its turn fails with the reason:

   > Stopped to free memory. This machine was about to run out, and this thread's processes held the most: 3.6 GB. The largest was `node node_modules/.bin/vitest run` at 2.0 GB.

4. Every other thread keeps working. If memory is still short, this repeats, one step at a time, until the machine recovers.
5. A stopped thread keeps its session and its worktree. The next message resumes it.

## Design

`src/main/memoryGuard.ts` is one fiber in the layer graph, so the desktop app and `hinacode serve` both run it. It works on Linux only. Every second it takes a reading, judges it, and kills at most one process or stops at most one thread.

### The reading

```ts
MemoryReading = { stalledPercent, freeBytes, capacityBytes }
```

- `stalledPercent` is the highest `full avg10` among `/proc/pressure/memory` and the `memory.pressure` of every cgroup from the root down to our own. It is the share of the last 10 seconds in which every task that wanted to run waited on memory.
- `freeBytes` of `capacityBytes` is the room under the tightest limit we live in. For the host that is `MemAvailable + SwapFree` of `MemTotal + SwapTotal`. For an ancestor cgroup with a finite `memory.max` it is `max - current` plus its file cache, plus the swap it may still use.

Where `systemd-oomd` runs, the last tenth of memory and of swap does not count as free. It kills a whole cgroup once both are more than 90% used, and on a 32 GB machine with 8 GB of swap that happens with up to 4 GB still free. Without swap it never acts on this rule, so everything counts.

It takes both because the machine dies in two ways, and neither shows in the other's number. Under a hard limit, or once swap is full, pressure stays near zero until the kill, and only free memory warns. With swap to spare, free memory looks fine while the machine thrashes, and `systemd-oomd` kills on pressure.

### The decision

| Reading                                                    | `judge` says                        | The message says                           |
| ---------------------------------------------------------- | ----------------------------------- | ------------------------------------------ |
| `freeBytes` under the reserve, `min(1 GiB, capacity / 10)` | `free`, at once                     | This machine was about to run out          |
| `stalledPercent` at 40 or more for 2 seconds               | `stall`, then count 2 seconds again | This machine was stalled waiting on memory |

`systemd-oomd` kills at 50% for 20 seconds on Ubuntu 24.04. Omarchy sets 60% for 10 seconds, which leaves less time, so the stall rule is timed against that.

Both read `avg10`, which the kernel updates every 2 seconds and which follows a stall slowly. A sudden full stall needs about 5 seconds to read 40% and about 9 to read 60%. After the stall ends, the average needs another 3 seconds or so to fall back under 60%, and `systemd-oomd` keeps counting until it does. So both steps must be over a few seconds before its deadline, not just before it.

| Hold and relief | First kill   | Thread stopped | `systemd-oomd` acts from | It still kills after both steps |
| --------------- | ------------ | -------------- | ------------------------ | ------------------------------- |
| 10 s and 6 s    | 15.4 to 18.5 | 21.4 to 25.6   | 19.4                     | always                          |
| 5 s and 6 s     | 10.3 to 13.4 | 16.4 to 20.5   | 19.4                     | always                          |
| 2 s and 5 s     | 7.3 to 10.5  | 12.3 to 15.8   | 19.4                     | never                           |

The times are seconds since a sudden full stall began, simulated over every alignment of the kernel's, the guard's and `systemd-oomd`'s clocks, with up to 0.3 s for the process scan and 1 s for the memory to come back.

A full stall of 5 seconds, such as a build starting, stays under the rule. One of 6 to 9 seconds can cost a process that holds the reserve, but not a thread: when no process is that large, the guard waits out the relief before it stops the thread. For 10 seconds after a kill the guard ignores the average, and it rests 10 seconds after a thread stops, because the average still holds the old stall and would blame a second thread for it.

### The clock

The guard measures with the monotonic clock, so setting the time cannot keep it off or end a wait early. On Linux that clock stands still while the machine sleeps, so a suspend adds nothing to a wait. When a check starts more than 10 seconds late, because the process was frozen, the guard forgets the readings from before and starts over. Slow readings don't count as late, because a machine that short of memory needs the guard most. A timer that wakes that late in a stall does count, because the guard cannot tell it from a freeze.

### The thread to stop

The guard stops only threads with a running turn. A thread's memory is the resident and swapped memory of its agent processes and of every process under them, from `/proc/<pid>/status`. A process that left the tree, such as a dev server started in the background, still counts when its `TMPDIR` is the thread's own temp folder. Sub-agents started with `run_agent` count toward their thread. Terminals do not, because the developer started those. `services/Ports.ts` keeps agent pids apart from terminal pids for this.

The reading covers the whole machine and its parent cgroups, so it includes what the guard never stops: a browser, an IDE, a `cargo build` in a terminal. Before it stops anything, the guard checks that the agents caused the shortage:

- Running agent threads together hold at least half of the used memory, `capacity - free`.
- The heaviest thread alone holds at least the reserve, so stopping it can bring free memory back above the reserve.

When both hold, the guard acts on the heaviest thread. Otherwise stopping a thread would not help, and the guard rests for 30 seconds. Without these checks, outside pressure would stop one idle agent thread every 10 seconds until none were left, while the process that caused it kept running.

### One process first

One process often holds nearly all of a thread's memory. On 2026-12-15 the guard stopped a thread that held 13.4 GB, and a single Python script held 12.9 GB of it. So the guard starts with the largest process under the agent, when that process alone holds at least the reserve:

1. `SIGKILL` the process.
2. Tell the thread through `AgentRunner.steerWhen` with priority `next`, which waits for the running tools. `now` would abort them. An agent that cannot be steered gets the message after its turn.
3. At the first check at least 5 seconds later, judge what happened since the kill. If the machine is still short, stop the heaviest thread whole.

`avg10` cannot answer step 3 by itself, because it still remembers the stall from before the kill. `shortageSince` takes that part out: `(now - then * e^(-t/10)) / (1 - e^(-t/10))`. The first reading at least 1.5 seconds after the kill is the baseline, because a large process takes a moment to exit. When the stall delays the guard itself and no reading arrives in time to leave 2 seconds after it, the reading from the kill stays the baseline. A reading that began before the 5 seconds were over never decides step 3, however late it arrives, because the machine may have recovered since. The next one starts as soon as the 5 seconds end.

If the thread's turn ends while the guard looks for it in step 3, the guard stops nothing. After a stall it waits another 5 seconds, as after a kill, and judges again. The memory of the ended turn may have been enough. When free memory was short, the next check starts again at step 1.

A wait shorter than 5 seconds would cover too few of the kernel's 2 second updates to tell the two stalls apart.

### The whole thread

1. `SIGKILL` every process the thread's memory counts, except its agents. That frees the memory at once.
2. `AgentRunner.abort(threadId, message)` ends the turn as `turn_failed` with the message and closes the provider session.

The thread keeps its `providerSessionId`, so the next message resumes it. The transcript shows the message the way it shows any failed turn. There is no new status, table or rpc method.

`HINACODE_MEMORY_GUARD=0` turns the guard off.

## Out of scope

- macOS and Windows. Neither has pressure files, and our one incident is from Linux.
- Codex and Muse threads. Each shares one app server across threads, so a process tree does not belong to one thread. The guard never measures or stops them.
- Threads with no running turn. A dev server that an idle thread left behind keeps its memory. The ports panel stops those, and removing the worktree stops the ones listening in it.
- A Resume button on a stopped thread. Issue #809 tracks an interrupted status with Resume, and a stopped thread should use it once it exists.
- A cgroup scope per agent with `MemoryMax`, which is how T3 Code does it. It needs systemd, and a limit per agent chosen before anyone knows what the machine can spare. The kernel still picks what dies. It also cannot see pressure while swap is free, which is what killed our cloud.
- Pausing a thread with `SIGSTOP` or `cgroup.freeze`. A paused process keeps its memory.
- A cap on concurrent turns. How many turns fit depends on what their tools do, and a fixed number cannot know that.
- Settings for the two thresholds.
- Many small threads that only add up to the shortage. When no single thread holds the reserve, the guard leaves them to the kernel and `systemd-oomd`.

## Verification

- `src/main/memoryGuard.test.ts` covers `judge`, `shortageSince`, the per-thread sum and the choice of thread.
- `src/main/memoryGuard.integration.test.ts` reads fixture `/proc` and cgroup trees for a host, a cgroup limit with no swap, and a container that shares the host's swap. On Linux it then runs the guard over real child processes: the largest process dies with `SIGKILL` while its turn goes on, and a shortage that outlasts it aborts the heaviest thread with the reason.
- `src/main/services/AgentRunner.integration.test.ts` checks that `abort` fails the turn with the message, closes the agent process, and leaves a thread that resumes.
- The kill of one process ran against real kernel pressure on 2026-12-23, in a cgroup with `MemoryHigh=350M` and 3 GB of swap. With one process looping over 1 GB, the guard killed it at 55.8% stalled and the turn went on, though `avg10` still read 41.6% five seconds later. With three looping over 600 MB each, the stall held at 59.5% after the first kill, and the guard stopped the thread six seconds later.
- The runs below predate the kill of one process, when the guard always stopped the whole thread. By hand, on a machine you can break, never your own. Ours was an 8 GB Ubuntu 24.04 VM with `systemd-oomd`. `hinacode serve` ran from the branch as a systemd user unit, with a fake `claude` whose turn starts a tool that allocates about 1.5 GB and keeps writing to it.

  | Machine                                            | Guard off (`HINACODE_MEMORY_GUARD=0`)                                                                          | Guard on                                                                                                        |
  | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
  | 6 GB zram plus 10 GB disk swap, 11 threads         | `systemd-oomd` killed the unit at 90 s. After a restart all 11 threads read `idle`, and no transcript says why | 6 threads stopped between 34 s and 85 s on the stall rule. 5 kept running, and the unit was alive at 180 s      |
  | 7.25 GiB limit on `user.slice`, no swap, 8 threads | The kernel killed a tool at 17 s, and systemd stopped the unit with `Failed with result 'oom-kill'`            | 4 threads stopped between 13 s and 20 s on the free memory rule. 4 kept running, and the unit was alive at 90 s |

  In both guarded runs a stopped thread showed the message and answered its next message. The desktop app, under the same limit with 6 threads, stopped 2 and stayed up.

  The numbers come from one VM and a synthetic tool that writes to all of its memory in a loop, the worst case for swap. The two thresholds have not been tuned on real agent workloads.
