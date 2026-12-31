# Perf harness

Measures the renderer and main process of a running hinacode instance over CDP. Start an isolated
instance first with `scripts/instance/launch.sh`, then:

```sh
node scripts/perf/seed.ts <user-data-dir> <repo>            # project + threads of 5 to 200 turns
node scripts/perf/seed.ts <user-data-dir> <repo> <projectId> # one 150-turn thread with 100 KB tool outputs
node scripts/perf/fatfill.ts <worktree> 60000               # fake node_modules to time worktree removal
node scripts/perf/measure.ts <port> <label> switch <threadId...>
node scripts/perf/measure.ts <port> <label> scroll <threadId> [pxPerFrame]   # PROFILE=1 writes a .cpuprofile
node scripts/perf/measure.ts <port> <label> archive <threadId>  # turns on worktree removal first
node scripts/perf/measure.ts <port> <label> typing <threadId>   # composer key-to-paint latency
node scripts/perf/measure.ts <port> <label> reply <threadId>    # needs HINACODE_MOCK_CLAUDE=stream
node scripts/perf/measure.ts <port> <label> typing-reply <threadId>  # typing while that reply streams
node scripts/perf/measure.ts <port> <label> find <threadId>          # twelve settled no-match queries
node scripts/perf/analyze-profile.ts .context/perf/<label>-scroll.cpuprofile
node scripts/perf/compare.ts <before-label> <after-label>
```

Results land in `.context/perf/`. Reload the renderer after seeding: the sidebar only reads threads at boot.

## Profile typing, streaming and thread switching

`measure.ts` reloads the renderer with `react-commits.js` installed where React DevTools would hook in, so
`typing`, `switch`, `reply` and `typing-reply` report which components rendered in every commit, next to the
renderer's script, style and layout time from `Performance.getMetrics`. Build both versions with
`HINACODE_KEEP_NAMES=1` to retain component names while keeping production minification enabled.
The harness fixes the viewport at 1280 by 820 CSS pixels and starts each capture at the home route.
The first switch must open a transcript rather than time a click on an already open thread.

| Scenario                  | What it does                                           | Read first                                    |
| ------------------------- | ------------------------------------------------------ | --------------------------------------------- |
| `typing <threadId>`       | Types 91 characters into the composer, 50 ms apart     | Key to next paint p50 and p95, renders/key    |
| `switch <threadId...>`    | Opens each thread from the sidebar, three rounds       | Open time, renders, long tasks                |
| `reply <threadId>`        | Sends "go" and waits until the mock reply has finished | Frame gaps, renders, `toolToWriting`          |
| `typing-reply <threadId>` | Sends "go", then types while the reply streams         | Key to next paint of keys that land mid-reply |

To open a thread in the middle of a long turn, start the instance with `HINACODE_MOCK_CLAUDE=long-turn` and send the
thread any prompt. The mock streams 400 reasoning and Bash steps, then keeps streaming text until Stop, so `switch`
can time it while it runs.

`reply` needs an instance started with `HINACODE_MOCK_CLAUDE=stream`. Its turn runs through the real main process:
reasoning, six reads, then the Markdown fixture in 30-character deltas every 20 ms. No account is used.
`toolToWriting` times the last read's result to the Writing line in three steps: to the first `text_delta` push
(the mock's 20 ms plus main's delta coalescing), from that push to the frame that shows it, and the total. Both
reply scenarios fail unless the fixture's text ends up on screen, so a failed turn cannot pass as a fast one.

To compare renderer builds, save each build and let `suite.sh` alternate them on one instance, so they share the
same data, main process and machine state. It runs under `CPU_THROTTLE=4` unless told otherwise, which makes
this machine closer to a low-end laptop.

```sh
S=scripts/instance
HINACODE_MOCK_CLAUDE=stream $S/launch.sh 9473 /tmp/kk-perf-ab
$S/seed-repo.sh /tmp/kk-perf-ab/repo && node scripts/perf/seed.ts /tmp/kk-perf-ab /tmp/kk-perf-ab/repo
HINACODE_KEEP_NAMES=1 pnpm build && cp -r out .context/perf/before-out   # on the base commit
HINACODE_KEEP_NAMES=1 pnpm build && cp -r out .context/perf/after-out    # on the change
scripts/perf/suite.sh 9473 /tmp/kk-perf-ab 5 before=.context/perf/before-out after=.context/perf/after-out
node scripts/perf/suite-compare.ts before after
```

`suite.sh` swaps only `out/renderer`, so a main-process change needs an instance per build. It refuses a label
that already has results, because `suite-compare.ts` takes the median over every run of a label. Judge latency by
p50 and p95; a single slow key or frame moves the max from run to run.

Every capture also writes `<label>-<name>.commits.json`. `commits.ts` groups its commits by which components
rendered, so a commit that repeats with more components than it needs stands out. `PROFILE=1` adds a CPU profile
for `analyze-profile.ts`. `TRACE=1` adds a trace that the DevTools Performance panel opens, and `trace-summary.ts`
totals its style, layout and paint work. Both add overhead, so compare only runs captured the same way.

Use total task duration and frame gaps when code moves into Promise continuations. CDP's script duration counter
can omit microtask work, so a lower script duration alone does not establish lower CPU use.
`find` changes twelve queries and waits for each debounced search to settle. Compare its task time and the
tokenization component's render count when changing find subscriptions.

### 2026-10-22 capture

On Linux under Xvfb, five interleaved runs per build at `CPU_THROTTLE=4`. The sidebar held 85 threads, and the
reply thread ended in three long fixture replies. Base is `982843a`. The candidate compiles the renderer with the
React Compiler, estimates messages at 500 px, keeps the last message id out of the shared transcript context,
moves the `text-shimmer` band with `translate`, and reads the open thread only when a thread is deleted.

| Measurement                        |    Base | Candidate | Change |
| ---------------------------------- | ------: | --------: | -----: |
| Typing, key to next paint p50      | 21.5 ms |   15.1 ms |   -30% |
| Typing, key to next paint p95      | 26.7 ms |   19.4 ms |   -27% |
| Typing mid-reply, key to paint p95 | 43.8 ms |   28.1 ms |   -36% |
| Thread switch, warm open           |  234 ms |    177 ms |   -24% |
| Thread switch, component renders   |    1604 |       507 |   -68% |
| Thread switch, long tasks          |  136 ms |      0 ms |  -100% |
| Reply, frame p95                   | 16.7 ms |    9.6 ms |   -43% |
| Reply, component renders           |    3612 |      1801 |   -50% |

A keystroke renders 4 components instead of 98. Paint events during a reply fell from about 390 to 40 in
`TRACE=1` captures once the shimmer moved to the compositor. Unthrottled, typing p50 went from 4.0 to 2.8 ms and a
warm switch from 49 to 45 ms. Raw captures use the `before3` and `after3` labels.

Deferring transcript updates with `useDeferredValue` was measured and left out. It did not move typing mid-reply,
because what still blocks a key then is commit work: LegendList measuring rows, the Markdown mount when the reply
finishes, and mermaid layout.

### 2026-11-11 capture

Xvfb, `CPU_THROTTLE=4`, 85 threads, five interleaved runs per build. Base is `bff862f5`. The candidate passes
`presenceAffectsLayout={false}` to the sidebar's `AnimatePresence`, so a turn starting or ending no longer re-renders
every row's motion wrapper, and moves `useAtomValue` out of the array literal that builds the transcript's `commands`,
which the React Compiler could not memoize while a hook sat inside it. Medians, with the range over five runs:

| Measurement                  | Base                   | Candidate              |
| ---------------------------- | ---------------------- | ---------------------- |
| Reply, component renders     | 4396 (4205 to 4398)    | 3150 (3101 to 3263)    |
| Reply, `MessageBody` renders | 321 (321 to 333)       | 59 (58 to 61)          |
| Reply, script                | 815 ms (795 to 935)    | 751 ms (726 to 794)    |
| Reply, all main-thread tasks | 2496 ms (2446 to 2960) | 2464 ms (2215 to 2540) |
| Reply, frames over 33 ms     | 15 (14 to 19)          | 16 (12 to 19)          |

The candidate removes work but no latency. Renders and script time do not overlap between builds; task time, frames,
typing, typing mid-reply and thread switches do. Typing mid-reply p95 is the third slowest of 55 keys, so it moves by
20 ms between runs of one build: 47 to 70 ms on base and 44 to 56 ms on the candidate, over six runs each.

What bounds a reply's frames: in a `TRACE=1` capture, every task over 33 ms falls at the start of the turn or in the
second after the reply completes, where the finished Markdown mounts in one 134 ms task. While the reply streams, no
task reaches 33 ms, and that is where most of the removed renders were. The root layer also repaints the whole
viewport on 228 frames of a reply, about 270 ms of paint and 420 ms of layerize. Giving the `text-shimmer` band its
own layer did not change that count, so something else invalidates the root layer.

These numbers do not compare with the 2026-10-22 table. Since then `measure.ts` fixed the viewport at 1280 by 820,
times a switch until the transcript is visible, and detects a reply by its `aria-busy` article.

## Time to first response

`first-response.ts` times one send from the Enter key to the reply on screen, through the real composer and real
agent accounts. It reloads the renderer on the thread, types the prompt one key every 50 ms (`KEY_INTERVAL_MS`),
presses Enter, and records push events and DOM changes against the keydown. Each send appends a line to
`.context/perf/first-response/<label>.jsonl`.

```sh
S=scripts/instance
$S/launch.sh 9481 /tmp/kk-ffr && $S/seed-repo.sh /tmp/kk-ffr/repo
$S/rpc.ts 9481 projects.create '{"name":"demo","rootPath":"/tmp/kk-ffr/repo","setupScript":null}'
node scripts/perf/first-response.ts suite 9481 before <projectId> 5 claude,codex
node scripts/perf/first-response.ts summary before after   # medians per provider and case
```

`suite` opens a new draft per run and sends a cold first message (`cold-new`), then a second one two seconds later
(`warm`). After 70 seconds, when Claude has closed its idle CLIs, it sends to each thread again (`cold-idle`). Set
`PROMPT` to change the prompt. It costs real tokens, so keep it short.

| Milestone               | Meaning                                                         |
| ----------------------- | --------------------------------------------------------------- |
| user message on screen  | The sent message renders, after admission in `AgentRunner`      |
| Thinking… shimmer       | The assistant's message renders, before it has any content      |
| provider bound          | `session_bound`, the provider's first event: the CLI has booted |
| first agent event       | Any event of the turn reaches the renderer                      |
| first content on screen | The assistant's message shows its first visible text            |
| first text delta        | The first reply text reaches the renderer                       |
| reply text on screen    | The reply's text is visible, which `ReplyText` holds until done |

Model time to first token moves by about a second between runs, so judge a change to session startup by
`provider bound` first.

## Measure startup, thread loads and background work in main

`main.ts` launches the built app itself, so it can time a cold start, and reads a span trace the main process
writes when `HINACODE_TRACE=<file>` is set: one line per rpc call, SQL query and spawned `git` or `gh` process,
with its parent span. Queries and processes are attributed to the rpc call that caused them, so background loops
don't blur the numbers for a thread open.

```sh
pnpm build
mkdir -p /tmp/kk-perf-real && sqlite3 ~/path/to/hinacode.sqlite ".backup /tmp/kk-perf-real/hinacode.sqlite"
node scripts/perf/main.ts base /tmp/kk-perf-real            # on the base build
node scripts/perf/main.ts after /tmp/kk-perf-real           # on the change, same profile
node scripts/perf/main.ts compare base after
```

It launches `RUNS` times (default 5) and reports the median time until the renderer page is up, rpc answers and
the sidebar shows a thread, with the SQL queries, SQL time and `git` and `gh` processes until then. On the last
launch it opens the two largest non-archived threads and the smallest one from the sidebar three times each
(cold, then switching back) and idles for `IDLE_SECONDS` (default 120) to count background queries and processes
per hour. Pass thread ids after the data dir to pick other threads. Results land in `.context/perf/<label>-main.json`.

The profile must live under `/tmp/kk-`. The instance runs with `HINACODE_MOCK_AGENTS=stream`, which serves Claude,
Codex and Muse from the simulation and turns off pull request guides, so a due auto-resume or queued message in the
copy streams a simulated reply instead of starting a real agent in the original checkout. Before each benchmark the
script clears every PR watch and disables every routine in the copy, so no routine creates a worktree there.
Each launch reopens the last route, so after the first run startup includes opening a thread. `PORT` picks the CDP
port (default 9290) and `DISPLAY_FOR_PERF` the X display (default `:99`).

## Measure freezes of the main process

`stalls.ts` boots the whole main process from source without a window and makes the calls that have frozen it. It
reports the longest gap between ticks of a 1 ms timer, which is how long every thread and client had to wait.

```sh
node scripts/perf/stalls.ts base     # on the base commit
node scripts/perf/stalls.ts after    # on the change
node scripts/perf/stalls.ts compare base after
```

Replace `node` with `ELECTRON_RUN_AS_NODE=1 pnpm exec electron` to measure the runtime of the desktop app.

The first run seeds `.context/perf/stalls-profile` with 1.4 GB: 10,556 messages with the size distribution of a
heavily used profile, one 24 MB thread, 30 large artifacts, and a folder of attachments whose thread is gone but whose
files are still mentioned. Set `PROFILE_DIR` to put it elsewhere. Each workload runs once to warm up and `RUNS`
(default 7) times for the result, which lands in `.context/perf/<label>-stalls.json`. No agent starts, because the
instance runs with `HINACODE_MOCK_AGENTS=stream`. Compare medians from the same machine and a similar load, since other
work on the machine moves the longest gap by up to 1.6 times.

## Measure many agents streaming at once

`fanout.ts` copies a profile, opens its largest thread, and starts the `long-turn` simulation on the next `THREADS`
(default 6) started threads, so they stream steadily in the background. Over `WINDOW_SECONDS` (default 15) it
records CPU per process kind, renderer task time, the latency of a cheap rpc sent every 100 ms, every write to
`message` or `message_part` the main process runs, and the bytes the main process wrote to disk. Build each side in turn and give each its own label:

```sh
pnpm build
sqlite3 ~/.hinacode/hinacode.sqlite ".backup /tmp/kk-perf-real/hinacode.sqlite"
node scripts/perf/fanout.ts base /tmp/kk-perf-real/hinacode.sqlite
node scripts/perf/fanout.ts after /tmp/kk-perf-real/hinacode.sqlite   # after rebuilding the change
node scripts/perf/fanout.ts compare base after
```

Each of `RUNS` (default 3) launches gets a fresh copy, with PR watches cleared and routines disabled. CPU comes
from `ps`, which Linux reports in whole seconds, so raise `WINDOW_SECONDS` there. The copies go under `DATA_ROOT`
(default `/tmp`). Bytes written come from `/proc/<pid>/io`, which counts nothing on tmpfs, so point `DATA_ROOT` at a
real disk to measure them.

## Check the open message parts migration

`partsMigration.ts` migrates a copy of a database to `<copy>.migrated` and checks that every thread's messages read
back identical through `Messages.list`.

```sh
sqlite3 -readonly ~/.hinacode/hinacode.sqlite ".backup /tmp/kk-perf-real/hinacode.sqlite"
node scripts/perf/partsMigration.ts /tmp/kk-perf-real/hinacode.sqlite
```

## Going back from an artifact

`artifact-back.ts` opens an artifact of each kind and goes back, with the panel's Back button and with the mouse's
back button. It times the first frame that shows the list and the frame where every card on screen has its preview,
and records long tasks, the main process's event loop gaps, commits, mounted cards and RPC calls. "Previews expired"
goes back right after a reload, which costs what a visit longer than the previews' 5 minute lifetime costs.

```sh
pnpm build
node scripts/perf/artifact-back.ts seed . /tmp/kk-artifacts 1100         # synthetic artifacts, like a heavily used profile
node scripts/perf/artifact-back.ts run . /tmp/kk-artifacts before-1      # ROUNDS launches, default 3
node scripts/perf/artifact-back.ts report before-1 before-2              # pools the runs
```

## Project switching

`project-switch.ts` clicks project rows and threads of other folders in the sidebar. It times the first frame with the
new header and the frame where the transcript is complete, and records the main process's event loop gaps, long
tasks, commits, RPC calls and queries of each switch. `STALLS` also blocks the main process for that many milliseconds
just before the click, which shows what a switch waits for when SQLite or a process start holds that thread.

```sh
pnpm build
node scripts/perf/project-switch.ts seed . /tmp/kk-switch                       # a 1.2 GB profile, set ARCHIVED_MB for less
STALLS=1000 node scripts/perf/project-switch.ts run . /tmp/kk-switch before     # ROUNDS launches, default 5
node scripts/perf/project-switch.ts report before
```

## Tab switching

`tab-switch.ts` clicks workspace tabs with recent, evicted and never-opened transcripts, with each side panel view open,
while another thread streams, from the keyboard, and with the main process blocked for a second. It times the frame
where the tab is active, the first frame of its page, and the frame where the transcript is visible. `others` times the
sidebar, history, side panel, settings and palette, `ROUNDS` times in one launch.

```sh
pnpm build
node scripts/perf/tab-switch.ts seed . /tmp/kk-tabs                    # a 1.2 GB profile, set ARCHIVED_MB for less
ONLY='^20 tabs' node scripts/perf/tab-switch.ts run . /tmp/kk-tabs before     # ROUNDS launches per scenario, default 3
CPU_THROTTLE=4 node scripts/perf/tab-switch.ts others . /tmp/kk-tabs before
node scripts/perf/tab-switch.ts report before
```

## Runtime budget

`budget.ts` launches two builds, such as a pull request and its base, in turn on the same seeded profile and
compares the medians. The JS bundle loads from disk, so its size says little about how fast the app feels; these
say more.

```sh
pnpm build                                                    # in both checkouts
node scripts/perf/budget.ts run <base-checkout> <head-checkout> .context/perf/runtime.json
node scripts/perf/budget.ts report .context/perf/runtime.json  # exits 1 over budget
```

| Measurement                 | How it is taken                                                                          |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| Launch to restored thread   | Spawn until the sidebar lists threads and the restored 200-turn transcript stops growing |
| CPU time until then         | User and system time of the Electron process tree, from `/proc`                          |
| Open a 40-turn thread       | Sidebar click until that transcript stops growing                                        |
| Idle CPU                    | CPU time of the process tree over `IDLE_SECONDS` (30) after a 5 s settle                 |
| Memory, all processes (PSS) | Sum of `Pss` in `/proc/<pid>/smaps_rollup` across the tree, after idle                   |
| Renderer JS heap            | `JSHeapUsedSize` after a forced GC                                                       |

Each build gets one warm-up launch, then `RUNS` (5) measured launches, alternating which build goes first. A
measurement fails only when the pull request's median exceeds the base by both the percentage and the absolute
amount in `budget.ts`, because a shared runner moves single launches by more than either alone. Comparing a build
with itself on one machine is the way to check that the limits still leave room for that noise. It is Linux only.

## Measure remote payload and transcript costs

```sh
node --expose-gc scripts/perf/remote.ts .context/perf/remote.json
```

This standalone probe uses synthetic data and the production schemas, `compactPush`, `compactMessage`, Events
layer, and Messages service. It creates an in-memory SQLite database with production migrations, so it needs no
running app or user profile. It reports raw JSON bytes, an independent per-frame deflate estimate, parse and
decode time, and publication plus serialization time for zero, one, and three clients. Full and compact fanout
workloads alternate for nine measured runs after warmup. The stream has 20 tool calls with 12 KiB inputs,
64 KiB outputs, 8 KiB diffs, and 100 text deltas.

Histories contain 200 and 2,000 messages. Each report separates complete database reads and their retained heap
increase from compacting, paging, encoding, and decoding the returned page. `--expose-gc` makes the retained heap
comparison collect garbage before and after a read. Read time includes SQL and JSON schema decoding. The current
handler reads the entire transcript before selecting its 64 KiB page, so a small response can still cost a large
allocation. The report also measures proof CPU cost and records an oversized single-message page.

These are Node CPU and byte measurements. They exclude transport, relay, TLS, compression context takeover,
Hermes, phone memory, and React rendering. Raw bytes are stable for the deterministic stream. Timing and heap
results depend on the machine. The report records CPU, Node version, load average, and sample counts.

## Profile the phone app

`mobile.ts` measures `apps/mobile` on the iOS simulator against an isolated desktop, in a Release build. It times
cold start to the thread list, opening a long thread, scrolling the thread list and that transcript, typing in the
composer, and a streamed reply. For each one it records JS frame gaps, long tasks, React commits with the
components each rendered, and React's own render time.

The harness ships only in a perf bundle. Setting `EXPO_PUBLIC_PERF_URL` at build time makes `metro.config.js` swap
React's production renderer for its profiling build, behind `apps/mobile/src/lib/perf.ts`, and keep function names.
Everything else is the Release build users get: Hermes bytecode, minified, `__DEV__` false. A normal build never
references the harness. A Debug build loads React's development renderer, so it has no harness and `mobile.ts`
times out waiting for the app.

```sh
S=scripts/instance
PORT=9305 DATA=/tmp/kk-perf-mobile UDID=<simulator udid> PERF=8105
HINACODE_MOCK_CLAUDE=stream $S/launch.sh $PORT $DATA
$S/seed-repo.sh $DATA/repo && node scripts/perf/seed.ts $DATA $DATA/repo --list
node $S/rpc.ts $PORT settings.set '{"remote":{"enabled":true,"bindHost":"127.0.0.1","port":48105}}'

cd apps/mobile && npx expo prebuild --platform ios   # once; keep app.json out of the commit
EXPO_PUBLIC_PERF_URL=http://127.0.0.1:$PERF xcodebuild -workspace ios/HinaCode.xcworkspace -scheme HinaCode \
  -configuration Release -sdk iphonesimulator -destination id=$UDID -derivedDataPath ../../.context/perf/dd build
cp -R ../../.context/perf/dd/Build/Products/Release-iphonesimulator/HinaCode.app ../../.context/perf/base.app
cd ../..

export PERF_UDID=$UDID PERF_PORT=$PERF PERF_CDP=$PORT PERF_LONG=<"long 200 turns" id> PERF_REPLY=<"small a" id>
PERF_APP=.context/perf/base.app node scripts/perf/mobile.ts run base-1
PERF_APP=.context/perf/after.app node scripts/perf/mobile.ts run after-1
# ...alternate base-2, after-2, and so on
node scripts/perf/mobile.ts compare base after
```

`seed.ts` prints the thread ids. `run` installs the app, pairs it with the desktop on first launch, then does three
cold starts and three rounds of the other workloads (`PERF_ROUNDS` changes that). It writes
`.context/perf/<label>-mobile.json` with the raw recordings, the bundle's hash and the load average.
`compare` pools every `<label>-<n>` run and prints medians with their spread.

| Measurement      | How it is taken                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cold start       | Launch to the first React commit, and to the frame after the thread list has projects. Includes launching the process, with a warm file cache               |
| Open long thread | Clears the transcript cache, pushes the route, then times the fetch, the first paint after it, and the last commit that mounted a component                 |
| Scroll           | Moves the list by a fixed offset every frame from JS (`scrollToOffset`). It measures the JS and React cost of new rows, not native scrolling                |
| Typing           | Calls the composer's `onChangeText` once per character, 50 ms apart, and times each key to its commit and to the next frame. Native text input is not in it |
| Reply            | Sends "go" to the desktop's paced mock reply and records until the reply completes and paints                                                               |

### Slow network

`PERF_REMOTE_PORT` pairs the phone with another port in place of the desktop's remote port. Put
[Toxiproxy](https://github.com/Shopify/toxiproxy) there to shape the link. Only the phone's connection to the desktop
goes through it; the harness's own channel stays fast. These settings give 400 ms round trips and 400 kbit/s each way:

```sh
toxiproxy-server -host 127.0.0.1 -port 8474 &
toxiproxy-cli create -l 127.0.0.1:48205 -u 127.0.0.1:48105 slow3g
for s in u d; do
  toxiproxy-cli toxic add -n latency-$s -t latency -a latency=200 -$s slow3g
  toxiproxy-cli toxic add -n bandwidth-$s -t bandwidth -a rate=50 -$s slow3g
done
PERF_REMOTE_PORT=48205 node scripts/perf/mobile.ts run base-3g-1
```

The Android emulator's `network speed` and `network delay` console commands do not shape this traffic, through
`adb reverse` or through `10.0.2.2`: a 1 MB download took the same 0.6 s with them on.

### Documents

`PERF_WORKLOADS` picks what `run` measures, from `cold`, `threads` and `documents`. It defaults to
`cold,threads`. `documents` opens a 2 KB, a 30 KB and a 300 KB document `PERF_ROUNDS` times each. Then it opens the
large one once more, measures memory, flings it and edits it from the desktop. `documents.ts` writes the three
documents, and the large one carries a 500 row line chart and a 50 row table.

```sh
node scripts/perf/seed-documents.ts $PORT <"small a" id>   # prints PERF_DOC_THREAD=... PERF_DOCS=...
export PERF_DOC_THREAD=<thread id> PERF_DOCS=small:<id>,medium:<id>,large:<id> PERF_WORKLOADS=documents
PERF_APP=.context/perf/base.app node scripts/perf/mobile.ts run base-doc-ios-1

# Android: a Release APK built with EXPO_PUBLIC_PERF_URL, on an emulator or phone adb sees
PERF_PLATFORM=android PERF_SERIAL=emulator-5554 PERF_APK=.context/perf/base.apk \
  node scripts/perf/mobile.ts run base-doc-android-1
```

On Android, `run` clears the app's data after installing it, so it pairs with this desktop rather than a server an
earlier session saved, and forwards `PERF_PORT` and the desktop's remote port with `adb reverse`. Cold start is timed on
the desktop's clock, from the launch command to the app's first `/hello`, because the emulator's wall clock drifts
from the host's. Native frame times come
from `packages/perf-frames`, a small Expo module that records `CADisplayLink` or `Choreographer` timestamps on the
main thread, only between `start()` and `stop()`. Xcode's Hitches and Core Animation FPS instruments do not run on
the simulator, so the app records them itself.

| Measurement               | How it is taken                                                                                                                                                                                                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document first content    | Pushes the document route, waits for the commit that mounts the view with testID `document`, then for the frame after the native view applies its first patch. The harness wraps the view's `applyPatch` to see that. Includes the fetch                                        |
| Document interactive      | The last commit that rendered a component, or the last applied native patch, before 1 s without either. Commits that render nothing are skipped: react-native-screens commits a no-op `DelayedFreeze` update when a push starts and ends, which says nothing about the document |
| Document last patch drawn | The frame after the native view applied the last patch of the open, so the whole document is in the view. Only native-view recordings have it                                                                                                                                   |
| Document JS parse         | Reads the same Markdown again after the recording and times `parseDocument` on it alone. Recordings of the old screen timed `documentSegments` and show under the same name                                                                                                     |
| Document Hermes heap      | `HermesInternal.getInstrumentedStats()` after the screen settles. It includes garbage not yet collected                                                                                                                                                                         |
| Document memory           | The app's `phys_footprint` from `footprint` on iOS, `TOTAL PSS` from `dumpsys meminfo` on Android, with the large document open                                                                                                                                                 |
| Document fling            | Ten fast swipes meant to land 600 ms apart, from `axe batch` on iOS and `adb shell input swipe` on Android. Gaps between native frame callbacks, plus `gfxinfo` on Android. `flingMs` holds how long the swipes really took                                                     |
| Document update           | The desktop saves the open large document with one paragraph changed. Times the `artifact.updated` push to the frame after the native view applies the patch it caused                                                                                                          |

A frame callback fires on every vsync the main thread is free for, so a gap over one vsync means the main thread was
busy. It does not see work on the render thread or the GPU. The simulator does not let `simctl` answer the
notification prompt, so deny it by hand once after the first install, or the swipes land on the prompt. `run` warns
when a fling samples no native frames.

Read these as relative numbers. The simulator runs on the Mac's CPU, and other simulators on the same Mac slow it
down, so alternate the two builds, compare medians, and write the load average down with them. `top` in the JSON
lists which components rendered most in each recording. For where JS time goes inside one workload, add
`react-native-release-profiler` to a throwaway build; it is not a dependency here.

Why this and not a ready-made tool: React Native DevTools' Performance panel records React tracks and JS samples,
but only in builds with the inspector, which a stock Release build leaves out. `<Profiler>` and React's commit
timings need the profiling renderer, which React Native ships in `Libraries/Renderer/implementations` but offers no
switch for. Expo's EAS Observe reports startup from Release builds, but only to a cloud dashboard. Flashlight is
Android only. So the harness uses what the Release runtime already has, `performance.now()`, the `longtask`
observer and `performance.rnStartupTiming`, plus the profiling renderer and a stand-in for the DevTools hook.

### 2026-10-24 phone capture

Release build of `8ef8ec4` with the perf harness, on an iPhone 17 Pro Max simulator (iOS 26) on an Apple silicon
Mac. Five runs, so 15 samples per number, alternated with two throwaway candidates. Other agents' simulators and
builds shared the Mac: the one-minute load average ran from 5 to 295. The thread list held 90 threads. The long
thread has 200 turns.

| Measurement                       |  Median | Spread       |
| --------------------------------- | ------: | ------------ |
| Cold start, launch to JS runtime  | 1636 ms | 1479 to 2344 |
| Cold start, bundle evaluation     |   45 ms | 37 to 114    |
| Cold start, launch to thread list | 1858 ms | 1686 to 2676 |
| Open long thread, first paint     |   44 ms | 31 to 61     |
| Open long thread, last mount      |  263 ms | 240 to 541   |
| Transcript scroll, longest commit |   10 ms | 8 to 16      |
| Typing, key to commit p50         |  3.8 ms | 2.9 to 4.5   |
| Typing, renders per key           |     7.1 | 7.1 to 28.4  |
| Reply, longest commit             |   16 ms | 13 to 21     |
| Reply, completion to paint        |   35 ms | 29 to 44     |

JS frame p95 stayed at 16.7 to 17.2 ms in every workload, with at most two frames over 33 ms. The simulator runs on
the Mac's CPU, so read commit times as a ranking. A phone is several times slower, so the largest commits are the
ones that turn into dropped frames there.

Top costs, largest first:

1. **Native startup before JS.** 1.64 s of the 1.86 s from launch to the thread list passes before React Native
   starts loading the bundle. `simctl launch` itself takes 0.2 to 0.5 s of that. Evaluating the bundle takes 45 ms,
   the first commit about 85 ms more, and loading the thread list about 140 ms more. Nothing in this capture
   attributes the native part. An `xctrace` App Launch recording on a device is the next step.
2. **A finished reply mounts its whole Markdown in one commit.** The longest commit in every reply run, 14 to 18 ms,
   mounts about 1,000 components (196 `Text`, 166 `Inline`, 120 `Block`) when the reply completes. While it
   streams, each delta re-renders only `ReplyText`, `MessageView` and `Chat`, about 0.9 ms. Cause: by design,
   `ReplyText` in `src/components/chat.tsx` shows nothing until a text part finishes, then mounts its whole
   `Markdown` tree in one commit and fades it in. Splitting that mount by block would spread it over frames.
3. **The hidden thread list re-renders every row.** With a thread open, each thread status change re-renders all
   91 `HomeRow` cells behind it, 7 to 9 ms per commit, twice per turn. A commit that is most likely the 30-second
   `useNow` tick re-renders all 90 `ThreadRow`s, each with its closed `ThreadActionsSheet` and two `Modal`s, in one
   16 ms commit. Suspected cause:
   `HomeList` in `src/app/index.tsx` subscribes to the whole `byId` map, and every row reads `useNow()` and mounts
   its own actions sheet (`src/components/thread-row.tsx`). Adding `freezeOnBlur` to the stack did not change the
   count. A smaller `windowSize` cut reply renders by 17% but cost 30 times the render time while scrolling the
   list, because rows then mount as they scroll in.
4. **Transcript batches.** Scrolling the long transcript mounts a batch of Markdown messages in commits of up to
   10 ms (`initialNumToRender={4}`, `maxToRenderPerBatch={2}` in `chat.tsx`). Opening the thread takes 13 commits
   and 263 ms to mount the visible messages, after a 44 ms first paint.
5. **Typing** costs two commits per key. One re-renders `InternalTextInput`, the other `Composer` and `Suggestions`
   (`src/components/composer.tsx`). That is about 1 ms per key, the smallest cost here.

### 2026-11-11 Android capture

Release build of `bff862f5` on the `hina35` emulator (Android 15, x86_64, SwiftShader) on the Linux VM, five rounds
per network. Slow 3G is the Toxiproxy setup under "Slow network".

| Measurement                       |     LAN | Slow 3G |
| --------------------------------- | ------: | ------: |
| Cold start, launch to thread list | 1445 ms | 1293 ms |
| Open long thread, fetched         |   58 ms |  684 ms |
| Open long thread, first paint     |   98 ms |  716 ms |
| Open long thread, last mount      |  274 ms |  872 ms |
| Typing, key to paint p95          |   18 ms |   18 ms |
| Reply, longest commit             |   31 ms |   28 ms |

Cold start times painting the cached thread list. Over Slow 3G each launch's connection sent about 260 bytes before
the next launch killed it, so no fresh list arrived inside the timed region. Opening the 200-turn thread costs one
400 ms round trip plus its first page: about 61 KB of JSON that deflates to 11 KB, 230 ms at 50 KB/s. Each network ran
once, not alternated, but the open times do not overlap (54 to 77 ms against 678 to 704 ms). A reply still re-renders all 86 `HomeRow`s twice, in commits of about 780 renders and up to
31 ms. Giving each unchanged thread a stable list item did not change that count, so the cells re-render for another
reason.

## Battery

`battery.ts` measures what the phone app spends while agents stream on the desktop, on an Android emulator or an iOS
simulator, in a Release build. It sits between the app and an isolated `hinacode serve` as a TCP proxy that counts
the bytes on the socket, keeps several mocked Claude threads streaming, and reads the app's CPU time: `/proc/<pid>/stat`
on Android, `ps` for the simulator's process on iOS. It measures 60 s on Home in the foreground, then 120 s after the
app went to the background.

```sh
DATA=/tmp/kk-battery PORT=48190
HINACODE_USER_DATA=$DATA HINACODE_MOCK_CLAUDE=stream HINACODE_SERVE_RELAY=off HINACODE_SERVE_AUTO_UPDATE=0 \
  node bin/hinacode.mjs serve --host 127.0.0.1 --port $PORT   # prints its pairing URL

export BATTERY_DATA_DIR=$DATA BATTERY_PAIRING_URL='<pairing URL>'
BATTERY_PLATFORM=android BATTERY_SERIAL=emulator-5580 node scripts/perf/battery.ts run android-base-1
BATTERY_PLATFORM=ios BATTERY_UDID=<simulator udid> node scripts/perf/battery.ts run ios-base-1
node scripts/perf/battery.ts compare android-base android-after
node scripts/perf/battery.ts check android-base android-after
```

Install the Release build first: the APK from `pnpm install:android`, or the `.app` from the `xcodebuild` line in
"Profile the phone app" with `simctl install`. The first run pairs the app through a `hinacode://connect` link to the
proxy, so launch the iOS app once by hand before it. The link carries the pairing URL's one-time secret, so copy the
new pairing URL from `hinacode serve` for each fresh install. The mock workload drives the daemon over its CLI socket. `BATTERY_STREAMS` (3) sets how many threads stream and
`BATTERY_GAP_MS` (4000) the pause between their turns. `compare` pools every `<label>-<n>` run and prints medians per
minute, CPU ranges, and host load. `check` requires three runs per build and fails unless background bytes and
foreground frames decrease by at least 90%. On Android it also requires 90% less background CPU. A simulator's
suspended background CPU cannot establish that improvement on iOS.

A capture fails if an owned mock turn fails or reaches a limit, its daemon connection drops, or any mock thread
completes no turn during a phase. Each new capture records completed turns. Frames and saved captures are decoded
with schemas before the budget is checked.

Alternate the builds, terminate the app between runs, and confirm that the foreground phase shows Home. Chat,
Files, and another retained thread have different workloads. Use a separate daemon and proxy port per platform
when running both together, so each phone sees exactly its own three streaming threads. The proxy's frame count
includes native WebSocket control frames. A TCP connection alone does not prove authentication; check the phone
shows connected threads before accepting a capture.

Keep simulator signing enabled; SecureStore needs the generated Keychain entitlement even in a simulator build.
A blank interface is a failed run. Pair with the intended proxy once through the app if the simulator ignores
the pairing link, then keep that port between runs. Pick an unused proxy port before pairing, such as
`BATTERY_PROXY_PORT=48399`, so another app's cached pairing cannot add authentication traffic to the counter.

| Measurement   | What it stands for                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------ |
| cpuMs         | The app's CPU time. On the simulator the app is suspended in the background, so it reads 0 there |
| bytesDown     | Bytes forwarded by the proxy, including bytes queued for a suspended receiver                    |
| framesDown    | WebSocket frames forwarded by the proxy, including control frames                                |
| activeSeconds | Seconds with traffic at the proxy, not device wakeups or measured radio activity                 |

Read these as relative numbers. The emulator and the simulator run on the Mac's CPU, and a phone's power draw also
depends on its radio and screen, which neither models. Do not convert these numbers to battery percentage or
claim that each frame wakes the radio.

### Capture power on physical phones

Connect trusted devices with Android USB debugging or iOS Developer Mode enabled. Install the Release builds
being compared and record each build's revision and artifact hash separately. Start an isolated daemon reachable
from the phones over the same Wi-Fi network, pair both apps with its LAN address, then keep its mock workload
running:

```sh
BATTERY_DATA_DIR=<daemon data dir> node scripts/perf/battery.ts load
```

Collect Android snapshots around the workload. No global battery statistics are reset. The snapshots record
charging state, model, emulator status, package battery statistics, and wake locks:

```sh
adb devices -l
node scripts/perf/device-power.ts android <serial> android-base start
# Use the app, then leave it in the background for a fixed interval.
node scripts/perf/device-power.ts android <serial> android-base stop
```

Subtract counters only across a continuous battery-statistics session. Use the same device, duration, charging
state, brightness, and network for each build. Android BatteryStats reports estimated energy; hardware power
rails or an external meter can provide stronger evidence. USB reverse forwarding does not measure Wi-Fi or
cellular radio costs. Use Wi-Fi for the app connection when comparing radio use. See
[Android's dumpsys documentation](https://developer.android.com/tools/dumpsys#batterystats).

For iOS, the installed Xcode must provide the Power Profiler template. Capture each build and an app-closed
device-idle control for the same duration:

```sh
xcrun devicectl list devices
node scripts/perf/device-power.ts ios <physical device udid> ios-base 10m
```

Artifacts go under `.context/battery/devices/<label>/`. The iOS command records a Power Profiler trace and its
table of contents. A paired debugger affects device sleep. For the final idle comparison, collect an untethered
on-device Performance Trace and open it in Instruments. Follow
[Apple's Power Profiler guide](https://developer.apple.com/documentation/xcode/measuring-your-app-s-power-use-with-power-profiler).
Repeat baseline and candidate captures in alternating order, then compare background energy against the same
90% reduction target. Physical power acceptance remains pending until these captures exist.

### Replay the saved battery results

The [2026-10-29 captures](results/mobile-battery-2026-10-29.json) include build hashes, raw measurements, idle
controls, and the hidden-tab checks. Recompute the budgets without running a device:

```sh
export BATTERY_RESULTS_FILE=scripts/perf/results/mobile-battery-2026-10-29.json
node scripts/perf/battery.ts check android-final-base android-final-cutoff
node scripts/perf/battery.ts check ios-compare-base ios-cutoff
```

There are three baseline and three final captures per platform. The Android background CPU median fell from
1719 to 35 ms/min; background bytes fell from 97522 to zero. iOS background bytes fell from 209418 to zero.
Foreground frames on Home fell by 98% on both platforms. Host load varied; each capture preserves it, and an
additional Android baseline control measured 1899 ms/min of background CPU. These are resource measurements,
not measured battery savings. Physical power acceptance remains pending.

## Measure streaming Markdown

Use an instance you launched with `scripts/instance/launch.sh`, with a main inspector as well as renderer CDP.
`launch.sh` does not expose a main-inspector option. Start once with `launch.sh` to prepare Xvfb and the
profile, then stop that instance and restart with the equivalent command below. Pick unused ports and
a fresh `/tmp/kk-` profile. Run from this checkout's root.

```sh
set -euo pipefail
S=scripts/instance
PORT=9362
MAIN_PORT=19362
DATA=/tmp/kk-perf-stream
REPO=$(pwd -P)
$S/launch.sh "$PORT" "$DATA"
$S/stop.sh "$DATA"

python3 scripts/perf/instrument-bundle.py

! curl -fs "http://127.0.0.1:$PORT/json/version" >/dev/null
! curl -fs "http://127.0.0.1:$MAIN_PORT/json/list" >/dev/null
setsid bash -c 'echo $$ >"$1/kk-verify.sid"; cd "$2"; exec env HINACODE_USER_DATA="$1" DISPLAY=:99 pnpm exec electron \
  --no-sandbox --disable-gpu --remote-debugging-port="$3" --inspect="127.0.0.1:$4" out/main/index.js' \
  _ "$DATA" "$REPO" "$PORT" "$MAIN_PORT" >"$DATA/electron.log" 2>&1 </dev/null &

node "$S/rpc.ts" "$PORT" settings.get
$S/doctor.sh "$PORT" "$DATA"
```

Wait for `settings.get` to answer successfully before running `doctor.sh`. The port probes must fail
to connect before the restart; stop if either answers. The session ID remains in `kk-verify.sid`, so
`doctor.sh` verifies ownership and `stop.sh` stops exactly this instance. The profile retains the
webhook port assigned by the original skill launch.

Use an empty benchmark thread, or one with a short final user message visible at the bottom. Do not
run an agent in that thread. Persisted assistant messages must be complete and approvals resolved.
Create an empty thread in the isolated app if needed, then copy its ID from the sidebar link or
`node "$S/rpc.ts" "$PORT" threads.list`. Do not send a prompt to an agent.

```sh
HINACODE_USER_DATA="$DATA" PARSE=1 node scripts/perf/stream.ts "$PORT" "$MAIN_PORT" baseline "$THREAD_ID"
HINACODE_USER_DATA="$DATA" PARSE=1 PROFILE=1 node scripts/perf/stream.ts "$PORT" "$MAIN_PORT" baseline-profile "$THREAD_ID"
```

Omit `PARSE=1` and the instrumentation step for frame measurements alone. `PROFILE=1` saves a
renderer CPU profile beside the result. Compare runs with the same `PARSE` and `PROFILE` settings;
instrumentation and profiling add overhead.

Each run verifies the renderer's file URL, main `process.cwd()`, matching BrowserWindow, and the
expected `HINACODE_USER_DATA`. It reloads the renderer, opens the sidebar link, and checks the selected
thread and persisted transcript before measuring. Reloading discards synthetic messages from the
previous run. The workload reaches the real preload event listener through main-process
`BrowserWindow.webContents.send('event', ...)`; it does not write synthetic messages to SQLite.

The fixed workload sends `message.created`, 160 `text_delta` events of 125 characters at 20 ms
intervals, and `turn_completed`. A main-process timer emits the deltas while the caller polls
completion. Frames use `performance.now()` inside rAF callbacks, so delayed JavaScript execution
appears in the gaps. One second of idle sampling must produce at least 30 frames in a visible
renderer. The run waits another 1000 ms after emission, then checks completion and final Markdown.
Visibility changes, unexpected thread events, missing deltas, and incomplete output fail the run.

`<label>-stream.json` records the workload text and SHA-256, viewport, emission timings, raw idle
and streaming gaps, `firstPaintMs` (first `text_delta` received to the first frame showing the
Writing line, since reply text stays hidden until it is complete), long tasks, parser samples, received events, and final DOM HTML and text.
Parser statistics measure the synchronous ReactMarkdown function, including processor creation,
parse, transform, and element creation. They are not total React render time. `PARSE=1` fails if the
loaded bundle has no matching instrumentation, no parse samples, or no parse of the final text.

The instrumenter changes only the current built ReactMarkdown function, matched in its minified shape. It saves the original
bundle and hash metadata under `.context/perf/` and refuses an unknown function shape or duplicate
instrumentation. Run `pnpm build` to restore `out/`; never add instrumentation to source files.

For a candidate build, stop the owned instance, run `pnpm build`, instrument again if requested, and
restart using the same command and profile. Run the doctor and use a new label:

```sh
HINACODE_USER_DATA="$DATA" PARSE=1 node scripts/perf/stream.ts "$PORT" "$MAIN_PORT" candidate "$THREAD_ID"
node scripts/perf/compare.ts baseline candidate
node scripts/perf/analyze-profile.ts .context/perf/baseline-profile-stream.cpuprofile
$S/stop.sh "$DATA"
pnpm build
```

The comparator refuses different workload hashes, persisted transcripts, viewports, capture settings,
or final rendered text. It prints frame, parser, and emission deltas and saves
`baseline-candidate-stream-comparison.json`. Run several fresh labels for each build and retain idle
and emission timings alongside the frame results. A faster parse does not by itself prove smoother
frames.

## Measure retained memory

Build first, then run from the checkout root:

```sh
pnpm build
node scripts/perf/memory.ts baseline history
node scripts/perf/memory.ts baseline claude
# Rebuild the candidate before repeating either workload.
node scripts/perf/memory.ts candidate history --check
node scripts/perf/memory.ts candidate claude --check
node scripts/perf/compare-memory.ts baseline candidate history
node scripts/perf/compare-memory.ts baseline candidate claude
```

Each run launches its own built Electron app through the repository's Playwright Electron driver.
It uses a fresh `/tmp/kk-memory-` profile and repository, checks the renderer path and main-process
ownership, then closes the app and removes that profile. On Linux, provide `DISPLAY` or use Xvfb.
On macOS, it uses the native window server. It never attaches to an existing app.

`history` seeds twelve running threads with 128 completed tool calls containing 64 KiB of output
per thread message. It opens each transcript through the sidebar, leaves all of them, delivers
completion pushes through the real preload boundary, and reopens the first. The data is synthetic;
no coding-agent turn runs. `--check` requires hidden histories to retain less than 20 MiB above the
seeded renderer heap. The workload contains 96 MiB of raw tool output, so this catches accumulating
histories while allowing normal UI overhead.

`claude` sends three short prompts through the composer using the real default Claude account.
These turns can incur API charges and load that account's configured hooks and MCP servers. It waits
70 seconds after the third result to sample idle processes. `--check` requires those Claude CLIs to
have exited, with no previously observed descendants left orphaned. It then sends a follow-up to
the first thread and checks that its provider session ID survives. A usage-limit result exercises
cleanup but does not prove a successful model answer.

Results and per-process RSS samples land in `.context/perf/<label>-<scenario>-memory.json`.
Screenshots land in `.context/shots/`. Renderer heap is measured after explicit garbage collection.
RSS is the sum for the owned app's process tree and can count shared pages more than once. Report it
as process-tree RSS, not private memory. Startup and thread-switch samples include temporary model
and command probes. The `claude` comparison uses the settled 70-second sample.

The comparator rejects failed captures and different workloads. It saves before, after, absolute
delta, and percentage change beside the captures. Keep the JSON and the build revision with any
performance claim. Captures also record a digest of uncommitted changes.

### 2026-10-14 capture

On macOS arm64, baseline `3941d33` and candidate `3a01bf1` used the workloads above:

| Measurement                                                   |    Baseline |  Candidate |  Change |
| ------------------------------------------------------------- | ----------: | ---------: | ------: |
| Renderer heap after twelve hidden threads finish              |  115.37 MiB |  19.11 MiB | -83.44% |
| Process-tree RSS after three Claude turns and 70 idle seconds | 3177.45 MiB | 898.33 MiB | -71.73% |

The Claude turns hit the default account's organization spend limit on both builds. Idle process
count fell from 29 to 5; no observed child processes remained orphaned. A separate successful
conversation recalled an earlier marker after its CLI exited and the next turn resumed the same
session. The 60-second grace preserves immediate follow-ups; later turns pay CLI startup time.

Raw captures use the `baseline-verified` and `final` labels. Mechanical comparisons are saved as
`.context/perf/baseline-verified-final-{history,claude}-memory-comparison.json`.

## Packaged alpha footprint

Build the release package, preserve that app, then compare packaged builds. Use an
unused renderer CDP port from 9600 to 9699; the main inspector uses that port plus 10000. The harness refuses occupied ports and verifies the launched PID, profile,
and renderer path. It clears `ELECTRON_RUN_AS_NODE`, uses `--use-mock-keychain`,
leaves GPU behavior enabled, and closes only its own app through CDP.

```sh
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm dist --mac -c.mac.notarize=false
ditto dist/mac-arm64/hinacode.app .context/perf/baseline.app
HINACODE_PERF_APP="$PWD/.context/perf/baseline.app/Contents/MacOS/hinacode" \
  PERF_SNAPSHOT=1 node scripts/perf/memory.ts baseline footprint
# Build the candidate package before repeating with another preserved app and label.
HINACODE_PERF_APP="$PWD/.context/perf/candidate.app/Contents/MacOS/hinacode" \
  PERF_SNAPSHOT=1 node scripts/perf/memory.ts candidate footprint
node scripts/perf/compare-memory.ts baseline candidate footprint
```

`footprint` seeds three projects and thirty threads. Five transcripts each have
2,000 messages containing deterministic Markdown, tool calls, and file changes;
the remaining threads have ten messages each. No agent turns run. Model, command,
and account discovery can still launch real CLI probes without sending a prompt.
Results report app RSS and auxiliary CLI RSS separately, plus each owned process.

Samples collect both JS heaps, record main CPU usage and active resource types,
and sample every five seconds: fifteen seconds empty, fifteen seconds seeded,
then five minutes after opening and leaving ten long threads. A switch waits for
the destination's final message and two animation frames. Main and renderer CPU
profiles cover the switches, including the collections between them. Use those
profiles for diagnosis, not uninstrumented frame-rate claims.

`PERF_SNAPSHOT=1` saves both heap snapshots after the final memory sample. Set
`PERF_IDLE_SECONDS=15` for a short exploratory capture; only compare captures with
the same setting. `HINACODE_PERF_PORT=9601` selects another isolated debugger port.
The comparator rejects different workloads and failed captures. Captures include
the package's `app.asar` SHA-256, checkout revision, and working-tree diff digest.
RSS can count shared pages twice and falls when macOS reclaims pages. Report
retained JS heap separately and repeat before making an RSS or startup claim.

The packaged `70b67f4` alpha baseline captured on macOS arm64 used label
`baseline-3`. Main heap was 36.07 MiB empty, 36.80 MiB seeded, and 39.52 MiB after
ten long-thread visits and five minutes idle. Renderer heap was 10.38, 17.15, and
24.35 MiB. The final app process-tree RSS was 478.80 MiB, with 62.53 MiB of CLI RSS
reported separately. Raw capture: `.context/perf/baseline-3-footprint-memory.json`;
CPU profiles and both heap snapshots use the same label. The transcript SHA-256
was `9ebcaf6cc0b04d8410400d71e2ba6c823bdffa292737b5156b3d35bf4d2e011d`.

For repeated empty-profile startup measurements, use the same packaged invocation
with scenario `startup`. It records time from process launch to the first settings
RPC answer, renderer paint entries relative to navigation, and fifteen seconds of
empty-profile samples. Alternate package order to reduce warm-cache bias. Memory
and switch samples from `footprint` or `startup` print one JSON line per metric.

Deferring the unused Linear SDK reduced median empty-profile main heap from
36.073 to 32.623 MiB and app RSS from 608.23 to 596.45 MiB across four alternating
runs per package. After ten long-thread visits and five minutes idle, main heap
fell from 39.52 to 35.61 MiB. Explicitly importing Linear into the candidate added
3.52 MiB retained heap and 12.64 MiB RSS. Startup and thread-switch differences
were within run-to-run variation. Raw comparisons use `baseline-3` / `candidate-2`
and `baseline-repeat` / `candidate-repeat`; repeated startup labels are
`baseline-startup-1` through `4` and `candidate-startup-1` through `4`.

Bundling Effect with its Node and SQLite adapters in main was measured against
the lazy-Linear package. Four alternating runs per package reduced median
settings-ready startup from 759.84 to 674.80 ms, initial main CPU through the first
post-GC sample from 739.26 to 623.37 ms, and empty main heap from 32.627 to
20.000 MiB. App RSS fell from 597.20 to 582.52 MiB, excluding CLIs. These startup
runs used warm package files and fresh profiles; wall-clock ranges overlap.
The first new-package pilot took 2.09 seconds and is not used as a speed claim.

Raw labels are `linear-bundle-startup-1` through `4` for the control and
`bundled-bundle-startup-1` through `4` for the candidate, summarized in
`.context/perf/bundle-startup-summary.json`. The live debugger counted 327 external
Effect scripts in the alpha and zero in the bundled app. The packaged candidate
also completed a mock Claude turn through the composer, served an authenticated
MCP call, and restored the transcript after restart. Its full long-transcript
capture is `bundled-full-2`; the later alpha control is `alpha-final-control`.

The direct final alpha/candidate pair used the same workload and 300-second idle:
main heap 39.522 to 22.149 MiB (-43.96%), app RSS 704.89 to 685.81 MiB (-2.71%),
renderer heap 24.377 to 24.417 MiB. Older RSS captures were substantially lower in
both unchanged and changed processes. Preserve all captures and use the adjacent
pair for this long-idle RSS comparison; the repeatable heap reduction is stronger
evidence. Run `compare-memory.ts alpha-final-control bundled-full-2 footprint`.
