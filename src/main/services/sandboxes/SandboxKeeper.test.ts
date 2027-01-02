import { generateKeyPairSync } from "node:crypto"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Clock, Duration, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { describe, expect, it } from "vitest"
import type { PushEvent, RpcMethod } from "../../../shared/contract.ts"
import type { Artifact, ArtifactKind } from "../../../shared/artifact.ts"
import type { Subagent } from "../../../shared/agent.ts"
import type {
  PullRequest,
  PullRequestDetail,
  PullRequestLink,
  PullRequestWatch,
  QueuedMessage,
  SandboxUse,
  TerminalSession,
  Thread,
} from "../../../shared/domain.ts"
import * as Db from "../../db/client.ts"
import { layer as boatLayer } from "../boat/Boat.ts"
import { API_KEY, type FakeBoat, withFake } from "../boat/testing.ts"
import { type CloudHooks, Environments, type ForwardedCall, type KeptCall, type MachinePower } from "../Environments.ts"
import { Events } from "../Events.ts"
import { GitHub } from "../GitHub.ts"
import { Projects } from "../Projects.ts"
import { RelayAccount } from "../RelayAccount.ts"
import * as Secrets from "../Secrets.ts"
import * as Settings from "../Settings.ts"
import { SourceControl } from "../SourceControl.ts"
import { type MovedThread, ThreadTransfer, ThreadTransferError } from "../ThreadTransfer.ts"
import { SandboxRecords, layer as recordsLayer, type SandboxRecord } from "./records.ts"
import { SandboxKeeper, layer as keeperLayer } from "./SandboxKeeper.ts"

const ENV = "cloud-1"
const SANDBOX = "sb-1"
const LINK = "record-1"
const OTHER_ENV = "cloud-2"
const OTHER_SANDBOX = "sb-2"
const CLEAN = "hinacode-work-check-done\n"
const FINGERPRINT = "a".repeat(40)
const NOW = Date.parse("2026-12-22T12:00:00.000Z")
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()
const RETRY_DELAY_MS = 5_000
let minutesPassed = 0
const now = () => NOW + minutesPassed * 60_000
const stoppedClock = Effect.clockWith((live) =>
  Effect.succeed<Clock.Clock>({
    currentTimeMillisUnsafe: now,
    currentTimeMillis: Effect.sync(now),
    currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
    currentTimeNanos: live.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) => (Duration.toMillis(duration) === RETRY_DELAY_MS ? Effect.yieldNow : live.sleep(duration)),
  }),
)

const threadOf = (fields: Partial<Thread> = {}): Thread => ({
  id: "thread-1",
  projectId: "remote-app",
  worktreeId: null,
  title: "Fix login",
  provider: "claude",
  model: "claude-opus-5-5",
  effort: null,
  fastMode: false,
  accessMode: "full",
  accountId: null,
  providerSessionId: null,
  forkedFrom: null,
  sideOf: null,
  parentId: null,
  status: "idle",
  usageLimit: null,
  sortIndex: 0,
  pinnedAt: null,
  snoozedUntil: null,
  settledAt: null,
  turnEndedAt: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: minutesAgo(600),
  updatedAt: minutesAgo(60),
  ...fields,
})

const settled = (fields: Partial<Thread> = {}) => threadOf({ settledAt: minutesAgo(1), ...fields })

const PR = "https://github.com/acme/app/pull/7"
const linkTo = (threadId: string): PullRequestLink => ({
  id: "link-1",
  threadId,
  url: PR,
  createdAt: minutesAgo(90),
  watch: null,
})

const watchBefore: PullRequestWatch = {
  generation: "g",
  events: ["checksFailed"],
  snapshot: null,
  wakes: 0,
  failures: 0,
  lastPolledAt: null,
  lastWokeAt: null,
}

const project = {
  id: "remote-app",
  name: "app",
  rootPath: "/home/user/app",
  kind: "folder",
  setupScript: null,
  createdAt: minutesAgo(600),
  updatedAt: minutesAgo(600),
  repository: "acme/app",
}

const terminalOf = (command: string | null): TerminalSession => ({
  id: "terminal-1",
  threadId: "thread-1",
  cwd: "/home/user/app",
  cols: 80,
  rows: 24,
  status: "running",
  exitCode: null,
  title: null,
  command,
  lastExitCode: null,
})

const queued: QueuedMessage = { id: "queued-1", text: "and then", attachments: [] }

const runningSubagent: Subagent = {
  id: "subagent-1",
  label: "review",
  callId: null,
  status: "running",
  summary: null,
  lastTool: null,
  toolUses: null,
  tokens: null,
  startedAt: minutesAgo(30),
  endedAt: null,
}

interface World {
  threads: ReadonlyArray<Thread>
  exported: ReadonlyArray<Thread> | null
  otherThreads: ReadonlyArray<Thread>
  tasks: ReadonlyArray<unknown>
  terminals: ReadonlyArray<unknown>
  subagents: ReadonlyArray<unknown>
  links: ReadonlyArray<PullRequestLink>
  failing: RpcMethod | null
  importFails: boolean
  pullRequest: PullRequest["status"]
  connected: boolean
  neverConnects: boolean
  changeWhileFallingAsleep: (() => void) | null
  messageWaits: boolean
  startsDuringSweep: boolean
  onImport: (() => void) | null
  readonly sleeping: Set<string>
  readonly removed: Array<string>
  readonly reconnected: Array<string>
  readonly power: Array<MachinePower | null>
  artifacts: ReadonlyArray<Artifact>
  readonly kept: Array<KeptCall>
  readonly imported: Array<{ projectId: string; moved: ReadonlyArray<MovedThread> }>
  readonly published: Array<PushEvent>
  hooks: CloudHooks | null
}

const exportOf = (threads: ReadonlyArray<Thread>) =>
  JSON.stringify(threads.map((thread) => ({ thread, messages: [], pullRequests: [], worktree: null, folders: [] })))

const answerOf = (world: World, id: string, { method }: ForwardedCall): unknown => {
  switch (method) {
    case "threads.list":
      return id === OTHER_ENV ? world.otherThreads : world.threads.filter(({ sideOf }) => sideOf === null)
    case "threads.sidechats":
      return id === OTHER_ENV ? [] : world.threads.filter(({ sideOf }) => sideOf !== null)
    case "projects.list":
      return [project]
    case "worktrees.list":
      return []
    case "backgroundTasks.list":
      return world.tasks
    case "terminal.list":
      return world.terminals
    case "subagents.list":
      return world.subagents
    case "artifacts.list":
      return world.artifacts
    case "pullRequests.all":
      return world.links
    default:
      return []
  }
}

const run = async <A, E>(
  use: (tools: {
    keeper: typeof SandboxKeeper.Service
    world: World
    fake: FakeBoat
    record: Effect.Effect<SandboxRecord | undefined>
  }) => Effect.Effect<A, E, SqlClient.SqlClient | SandboxRecords | Settings.Settings>,
  seed: {
    readonly phase?: SandboxRecord["phase"]
    readonly state?: string
    readonly use?: SandboxUse
    readonly label?: SandboxUse | null
    readonly githubLoginSent?: boolean
  } = {},
) =>
  withFake(async (fake) => {
    minutesPassed = 0
    const world: World = {
      threads: [threadOf()],
      exported: null,
      otherThreads: [],
      tasks: [],
      terminals: [],
      subagents: [],
      links: [],
      failing: null,
      importFails: false,
      pullRequest: "open",
      connected: true,
      neverConnects: false,
      changeWhileFallingAsleep: null,
      messageWaits: false,
      startsDuringSweep: false,
      onImport: null,
      sleeping: new Set(),
      removed: [],
      reconnected: [],
      power: [],
      artifacts: [],
      kept: [],
      imported: [],
      published: [],
      hooks: null,
    }
    const forward = (id: string, call: ForwardedCall) =>
      Effect.sync(() =>
        call.method === world.failing
          ? { error: { tag: "Failed", message: `${call.method} failed` } }
          : { result: answerOf(world, id, call) },
      )
    const fakes = Layer.mergeAll(
      Layer.succeed(Environments, {
        list: Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          if (world.startsDuringSweep) yield* sql`UPDATE sandbox_machine SET phase = 'ready'`
          return {
            clouds: [
              { id: ENV, status: world.connected ? "connected" : "offline" },
              { id: OTHER_ENV, status: world.sleeping.has(OTHER_ENV) ? "offline" : "connected" },
            ],
          }
        }),
        hasWaitingMutation: () => Effect.sync(() => world.messageWaits),
        sleeping: Effect.sync(() => new Set(world.sleeping)),
        forward,
        sleep: (id: string, calls: ReadonlyArray<KeptCall>, isStill: (answers: ReadonlyArray<unknown>) => boolean) =>
          Effect.sync(() => {
            world.changeWhileFallingAsleep?.()
            const required = calls.filter(({ optional }) => optional !== true)
            if (!isStill(required.map((call) => answerOf(world, id, call)))) return false
            world.kept.push(...calls)
            world.sleeping.add(id)
            if (id === ENV) world.connected = false
            return true
          }),
        reconnect: (id: string) =>
          Effect.sync(() => {
            world.reconnected.push(id)
            world.sleeping.delete(id)
            world.connected = !world.neverConnects
          }),
        setPower: (id: string, power: MachinePower | null) =>
          Effect.sync(() => {
            if (id === ENV) world.power.push(power)
          }),
        remove: (id: string) =>
          Effect.flatMap(SqlClient.SqlClient, (sql) => sql`DELETE FROM environment WHERE id = ${id}`).pipe(
            Effect.andThen(Effect.sync(() => void world.removed.push(id))),
            Effect.orDie,
          ),
        hook: (hooks: CloudHooks) => Effect.sync(() => void (world.hooks = hooks)),
      } as unknown as typeof Environments.Service),
      Layer.succeed(Projects, {
        listWithRepositories: Effect.succeed([{ id: "local-app", kind: "folder", repository: "acme/app" }]),
      } as unknown as typeof Projects.Service),
      Layer.succeed(RelayAccount, {
        status: Effect.succeed({ state: "signedOut" }),
      } as unknown as typeof RelayAccount.Service),
      Layer.mock(SourceControl, {
        installedFor: () => Effect.succeed(true),
        pullRequestDetail: () =>
          Effect.succeed({
            status: "open",
            checks: "failing",
            review: null,
            mergeable: "mergeable",
            head: "abc",
            checkRuns: [{ name: "test", status: "failing" }],
            comments: [],
          } as unknown as PullRequestDetail),
        pullRequest: () => Effect.sync(() => ({ status: world.pullRequest }) as PullRequest),
      }),
      Layer.mock(GitHub, {
        auth: Effect.succeed({ type: "signedIn" as const, host: "github.com", login: "octocat" }),
        token: Effect.succeed("machine-login"),
      }),
      Layer.mock(ThreadTransfer, {
        import: (projectId, moved, alongside) =>
          world.importFails
            ? Effect.fail(new ThreadTransferError({ message: "disk full" }))
            : Effect.suspend(() => {
                world.onImport?.()
                return alongside
              }).pipe(
                Effect.mapError(({ message }) => new ThreadTransferError({ message })),
                Effect.as(moved.map(({ exported }) => exported.thread)),
                Effect.tap(() => Effect.sync(() => void world.imported.push({ projectId, moved }))),
              ),
      }),
      Layer.succeed(Events, { publish: (event) => Effect.sync(() => void world.published.push(event)) }),
    )
    const layer = keeperLayer.pipe(
      Layer.provideMerge(recordsLayer),
      Layer.provide(fakes),
      Layer.provide(boatLayer({ BOAT_API_KEY: API_KEY, BOAT_API_BASE: fake.baseUrl }, { pollSeconds: 0.01 })),
      Layer.provideMerge(Settings.layer(mkdtempSync(join(tmpdir(), "hinacode-keeper-")))),
      Layer.provide(Secrets.layer),
      Layer.provideMerge(Db.layer(":memory:")),
      Layer.provide(Layer.mergeAll(NodeServices.layer, Secrets.noKeyring)),
    )
    const { phase = "ready", state = "ready", use: recordUse = "thread", label = recordUse } = seed
    fake.answerScript("hinacode-work-check-done", CLEAN)
    fake.answerScript("hinacode export", () => exportOf(world.exported ?? world.threads))
    fake.seedSandbox(SANDBOX, state, label === null ? {} : { hinacode: label, "hinacode-link": LINK })
    return Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`INSERT INTO environment ${sql.insert({ id: ENV, name: "boat", host: "fake", port: 443, createdAt: minutesAgo(600) })}`
        yield* sql`INSERT INTO sandbox_machine ${sql.insert({
          id: LINK,
          provider: "boat",
          sandboxId: SANDBOX,
          environmentId: ENV,
          use: recordUse,
          phase,
          ...(seed.githubLoginSent !== undefined && { githubLoginSent: Number(seed.githubLoginSent) }),
          createdAt: minutesAgo(600),
        })}`
        const records = yield* SandboxRecords
        const record = Effect.map(Effect.orDie(records.all), (all) => all.find(({ id }) => id === LINK))
        return yield* use({ keeper: yield* SandboxKeeper, world, fake, record })
      }).pipe(Effect.provide(layer), Effect.provideServiceEffect(Clock.Clock, stoppedClock)),
    )
  })

describe("a resumed sandbox that ran on this machine's GitHub login", () => {
  const { publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  })

  it.each([
    ["gets it again", { githubLoginSent: true }, true, 0, true],
    ["does not get it once the user took the permission back", { githubLoginSent: true }, false, 0, false],
    ["does not get it when it still has one", { githubLoginSent: true }, true, 1, false],
    ["does not get it on its own word that it had one", { githubLoginSent: false }, true, 0, false],
  ])("%s", (_, seed, sendGitHubLogin, lostLogin, isSent) =>
    run(
      ({ keeper, fake }) =>
        Effect.gen(function* () {
          yield* Settings.Settings.use((settings) => settings.set({ sandboxes: { sendGitHubLogin } }))
          fake.answerScript("readlink", "", lostLogin)
          fake.answerScript("openssl genrsa", publicKey)
          yield* keeper.wake(ENV)
          expect(fake.commands.some((command) => command.includes("openssl pkeyutl"))).toBe(isSent)
        }),
      { state: "archived", ...seed },
    ),
  )

  it("does not get it when the setting is turned off while the sandbox makes its key", () =>
    run(
      ({ keeper, fake }) =>
        Effect.gen(function* () {
          const settings = yield* Settings.Settings
          yield* settings.set({ sandboxes: { sendGitHubLogin: true } })
          fake.answerScript("readlink", "", 0)
          fake.answerScript("openssl genrsa", () => {
            Effect.runSync(settings.set({ sandboxes: { sendGitHubLogin: false } }))
            return publicKey
          })
          yield* keeper.wake(ENV)
          expect(fake.commands.some((command) => command.includes("openssl genrsa"))).toBe(true)
          expect(fake.commands.some((command) => command.includes("openssl pkeyutl"))).toBe(false)
        }),
      { state: "archived", githubLoginSent: true },
    ))
})

describe("an idle cloud thread", () => {
  it("is put to sleep before its sandbox stops, and a message starts it again", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        yield* keeper.sweep
        expect([...world.sleeping]).toEqual([ENV])
        expect(fake.stopped).toEqual([SANDBOX])
        yield* world.hooks!.offlineMutation(ENV, "threads.send")
        expect(fake.resumed).toHaveLength(1)
        expect(world.reconnected).toEqual([ENV])

        yield* keeper.sweep
        expect(fake.stopped).toEqual([SANDBOX])
        expect(fake.sandboxIds()).toEqual([SANDBOX])
      }),
    ))

  it.each<[string, Partial<World>]>([
    ["finished a turn just now", { threads: [threadOf({ turnEndedAt: minutesAgo(2) })] }],
    ["is running", { threads: [threadOf({ status: "running" })] }],
    ["waits for an approval", { threads: [threadOf({ status: "awaiting_approval" })] }],
    [
      "has a scheduled message",
      { threads: [threadOf({ scheduled: [{ id: "s", text: "later", attachments: [], sendAt: minutesAgo(-60) }] })] },
    ],
    [
      "resumes by itself at the usage reset",
      {
        threads: [
          threadOf({
            status: "limited",
            usageLimit: { kind: "usage", message: "", reset: { at: minutesAgo(-60), autoResume: true } },
          }),
        ],
      },
    ],
    ["has a background task", { tasks: [{ id: "task" }] }],
    ["runs a command in a terminal", { terminals: [terminalOf("pnpm test")] }],
    ["has a running sub-agent", { subagents: [runningSubagent] }],
    [
      "has a side chat that still answers",
      { threads: [threadOf(), threadOf({ id: "side-1", sideOf: "thread-1", status: "running" })] },
    ],
    [
      "shares its machine with a busy thread",
      { threads: [threadOf(), threadOf({ id: "thread-2", status: "running" })] },
    ],
  ])("keeps running when it %s", (_, state) =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        Object.assign(world, state)
        yield* keeper.sweep
        expect(fake.stopped).toEqual([])
        expect(world.sleeping.size).toBe(0)
      }),
    ),
  )

  it.each([
    ["keeps running while the user works in its terminal", "terminal.write", []],
    ["keeps running while a file arrives", "files.receive.chunk", []],
    ["keeps running while a file is read from it", "fs.readChunk", []],
    ["stops although something still reads from it", "threads.list", [SANDBOX]],
  ] as const)("%s", (_, method, stopped) =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        yield* world.hooks!.answered(ENV, method)
        yield* keeper.sweep
        expect(fake.stopped).toEqual(stopped)
      }),
    ),
  )

  it.each<[string, Partial<World>]>([
    ["holds a queue that a stopped turn left", { threads: [threadOf({ queue: [queued] })] }],
    ["has an open terminal that runs nothing", { terminals: [terminalOf(null)] }],
  ])("stops when it %s", (_, state) =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        Object.assign(world, state)
        yield* keeper.sweep
        expect(fake.stopped).toEqual([SANDBOX])
      }),
    ),
  )

  it("is shown as starting while a message resumes it", () =>
    run(({ keeper, world }) =>
      Effect.gen(function* () {
        yield* keeper.sweep
        yield* world.hooks!.offlineMutation(ENV, "threads.send")
        expect(world.power).toEqual(["starting"])
      }),
    ))

  it("is shown as stopped, not offline, when boat stopped it", () =>
    run(
      ({ keeper, world }) =>
        Effect.gen(function* () {
          world.connected = false
          world.neverConnects = true
          yield* keeper.sweep
          expect(world.power[0]).toBe("stopped")
        }),
      { state: "archived" },
    ))

  it("is shown as out of reach once it runs but does not connect", () =>
    run(({ keeper, world }) =>
      Effect.gen(function* () {
        world.connected = false
        yield* keeper.sweep
        expect(world.power).toEqual([])
        minutesPassed = 1
        yield* keeper.sweep
        expect(world.power).toEqual([null])
      }),
    ))

  it("leaves the composer the commands of its thread, and the project its closing line", () =>
    run(({ keeper, world }) =>
      Effect.gen(function* () {
        yield* keeper.sweep
        for (const method of ["commands.list", "threads.closingLine"])
          expect(world.kept).toContainEqual({ method, payload: { threadId: "thread-1" }, optional: true })
      }),
    ))

  it("leaves its artifacts readable, the newest first when there is too much to keep", () =>
    run(({ keeper, world }) =>
      Effect.gen(function* () {
        const artifactOf = (id: string, minutes: number, mebibytes: number, kind: ArtifactKind = "page"): Artifact => ({
          id,
          kind,
          title: id,
          entry: "index",
          version: 1,
          files: [{ path: "index", type: "text/plain", size: mebibytes * 1024 * 1024 }],
          createdAt: minutesAgo(90),
          updatedAt: minutesAgo(minutes),
        })
        world.artifacts = [
          artifactOf("oldest", 80, 50),
          artifactOf("report", 30, 20),
          artifactOf("plan", 20, 1, "document"),
          artifactOf("sketch", 10, 1, "whiteboard"),
        ]
        yield* keeper.sweep
        const kept = world.kept.filter(({ optional }) => optional)
        const methodsFor = (id: string) =>
          kept.filter(({ payload }) => (payload as { id: string }).id === id).map(({ method }) => method)
        expect(methodsFor("report")).toEqual(
          expect.arrayContaining(["artifacts.file", "artifacts.readData", "artifacts.feedback", "artifacts.preview"]),
        )
        expect(methodsFor("plan")).toContain("artifacts.readDocument")
        expect(methodsFor("sketch")).toContain("artifacts.readWhiteboard")
        expect(methodsFor("oldest")).toEqual([])
      }),
    ))

  it.each([
    ["someone looks at it", "fs.watch"],
    ["a transfer to it was cut off", "files.receive.cancel"],
  ] as const)("does not wake because %s", (_, method) =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        yield* keeper.sweep
        const error = yield* Effect.flip(world.hooks!.offlineMutation(ENV, method))
        expect(error.message).toContain("stopped")
        expect(fake.resumed).toEqual([])
      }),
    ),
  )

  it("is woken once, not again and again, when its HinaCode never answers", () =>
    run(
      ({ keeper, world, fake }) =>
        Effect.gen(function* () {
          world.connected = false
          world.neverConnects = true
          yield* keeper.sweep
          expect(fake.resumed).toHaveLength(1)
          fake.seedSandbox(SANDBOX, "archived", { hinacode: "thread", "hinacode-link": LINK })
          yield* keeper.sweep
          expect(fake.resumed).toHaveLength(1)
        }),
      { state: "archived" },
    ))

  it("is stopped with a reason once its HinaCode has not answered for half an hour", () =>
    run(({ keeper, world, fake, record }) =>
      Effect.gen(function* () {
        world.connected = false
        yield* keeper.sweep
        minutesPassed = 29
        yield* keeper.sweep
        expect(fake.stopped).toEqual([])
        minutesPassed = 31
        yield* keeper.sweep
        expect(fake.stopped).toEqual([SANDBOX])
        expect(yield* record).toMatchObject({ phase: "ready", kept: { reason: "failed" } })
      }),
    ))

  it("keeps running when a message arrives while it is put to sleep", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        world.changeWhileFallingAsleep = () => {
          world.threads = [threadOf({ status: "running" })]
        }
        yield* keeper.sweep
        expect(fake.stopped).toEqual([])
      }),
    ))

  it("wakes once when its pull request merges, so its own HinaCode can settle it", () =>
    run(
      ({ keeper, world, fake }) =>
        Effect.gen(function* () {
          world.links = [linkTo("thread-1")]
          world.pullRequest = "merged"
          world.sleeping.add(ENV)
          world.connected = false
          yield* keeper.sweep
          expect(fake.resumed).toHaveLength(1)
          yield* keeper.sweep
          expect(fake.resumed).toHaveLength(1)
        }),
      { state: "archived" },
    ))

  it("wakes once, not again and again, for news that its own HinaCode does not deliver", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        world.links = [{ ...linkTo("thread-1"), watch: watchBefore }]
        for (let round = 0; round < 4; round += 1) {
          yield* keeper.sweep
          minutesPassed += 11
        }
        expect(fake.resumed).toHaveLength(1)
      }),
    ))

  it.each(["interrupted", "limited"] as const)("does not wake for pull request news while it is %s", (status) =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        world.threads = [threadOf({ status })]
        world.links = [{ ...linkTo("thread-1"), watch: watchBefore }]
        yield* keeper.sweep
        yield* keeper.sweep
        expect(fake.stopped).toEqual([SANDBOX])
        expect(fake.resumed).toEqual([])
      }),
    ),
  )

  it("is stopped with a reason when it is connected but its answers stay unusable", () =>
    run(({ keeper, world, fake, record }) =>
      Effect.gen(function* () {
        world.failing = "subagents.list"
        yield* keeper.sweep
        minutesPassed = 31
        yield* keeper.sweep
        expect(fake.stopped).toEqual([SANDBOX])
        expect(yield* record).toMatchObject({ kept: { reason: "failed" } })
        world.connected = false
        yield* keeper.sweep
        expect(fake.resumed).toEqual([])
      }),
    ))

  it("is stopped once after the user removed its machine, and not again after a Start", () =>
    run(({ keeper, fake, record }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`UPDATE sandbox_machine SET environment_id = NULL`
        yield* keeper.sweep
        expect(fake.stopped).toEqual([SANDBOX])
        expect(yield* record).toMatchObject({ kept: { reason: "failed" } })
        fake.seedSandbox(SANDBOX, "ready", { hinacode: "thread", "hinacode-link": LINK })
        yield* keeper.sweep
        expect(fake.stopped).toEqual([SANDBOX])
      }),
    ))

  it.each<[string, Partial<World>]>([
    [
      "it works, although other answers are unusable",
      { threads: [threadOf({ status: "running" })], failing: "subagents.list" },
    ],
    ["its thread list cannot be read, so nobody knows whether it works", { failing: "threads.list" }],
  ])("is never stopped while %s", (_, state) =>
    run(({ keeper, world, fake, record }) =>
      Effect.gen(function* () {
        Object.assign(world, state)
        yield* keeper.sweep
        minutesPassed = 31
        yield* keeper.sweep
        expect(fake.stopped).toEqual([])
        world.threads = [threadOf({ status: "running" })]
        world.failing = null
        yield* keeper.sweep
        yield* keeper.sweep
        expect(yield* record).toMatchObject({ kept: null })
      }),
    ),
  )

  it("wakes when the pull request of an interrupted thread merges", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        world.threads = [threadOf({ status: "interrupted" })]
        world.links = [linkTo("thread-1")]
        yield* keeper.sweep
        world.pullRequest = "merged"
        yield* keeper.sweep
        expect(fake.resumed).toHaveLength(1)
      }),
    ))

  it("wakes once when what it last said no longer fits this version", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        yield* keeper.sweep
        world.failing = "threads.list"
        yield* keeper.sweep
        expect(fake.resumed).toHaveLength(1)
      }),
    ))

  it("stays asleep while its pull request is open", () =>
    run(
      ({ keeper, world, fake }) =>
        Effect.gen(function* () {
          world.links = [linkTo("thread-1")]
          world.sleeping.add(ENV)
          world.connected = false
          yield* keeper.sweep
          expect(fake.resumed).toEqual([])
        }),
      { state: "archived" },
    ))
})

describe("a finished cloud thread", () => {
  it("is stored here before its sandbox and machine are deleted", () =>
    run(({ keeper, world, fake, record }) =>
      Effect.gen(function* () {
        world.threads = [settled(), threadOf({ id: "draft", status: "draft" })]
        yield* world.hooks!.answered(ENV, "threads.settle")
        expect(
          world.imported.map(({ projectId, moved }) => [projectId, moved.map(({ exported }) => exported.thread.id)]),
        ).toEqual([["local-app", ["thread-1"]]])
        expect(fake.sandboxIds()).toEqual([])
        expect(fake.deletedConfirmHeaders).toEqual([SANDBOX])
        expect(world.removed).toEqual([ENV])
        expect(yield* record).toBeUndefined()
        expect(world.published).toContainEqual(expect.objectContaining({ type: "thread.updated" }))
        yield* keeper.sweep
      }),
    ))

  it("is stored with its side chat", () =>
    run(({ keeper, world }) =>
      Effect.gen(function* () {
        world.threads = [settled(), threadOf({ id: "side-1", sideOf: "thread-1" })]
        yield* keeper.sweep
        expect(world.imported[0]?.moved.map(({ exported }) => exported.thread.id)).toEqual(["thread-1", "side-1"])
      }),
    ))

  it.each<[string, ReadonlyArray<Thread>]>([
    ["a message", [threadOf({ status: "running" })]],
    [
      "a side chat question",
      [settled(), threadOf({ id: "side-1", sideOf: "thread-1", status: "interrupted", updatedAt: minutesAgo(0) })],
    ],
  ])("starts again when another device sent it %s just before HinaCode stopped", (_, exported) =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        world.threads = [settled()]
        world.exported = exported
        yield* keeper.sweep
        expect(world.imported).toEqual([])
        expect(fake.sandboxIds()).toEqual([SANDBOX])
        expect(world.reconnected).toEqual([ENV])
        expect(fake.commands.at(-1)).toContain("systemctl start hinacode")
      }),
    ),
  )

  it("waits until every thread on the sandbox is finished", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        world.threads = [settled(), threadOf({ id: "thread-2", status: "running" })]
        yield* world.hooks!.answered(ENV, "threads.settle")
        yield* keeper.sweep
        expect(fake.sandboxIds()).toEqual([SANDBOX])
        expect(fake.stopped).toEqual([])
      }),
    ))

  it("is stopped and kept while it holds work that is nowhere else, until it runs again", () =>
    run(({ keeper, world, fake, record }) =>
      Effect.gen(function* () {
        world.threads = [settled()]
        fake.answerScript("hinacode-work-check-done", `2\t0\t3\t${FINGERPRINT}\t/home/user/app\n${CLEAN}`)
        yield* keeper.sweep
        expect(yield* record).toMatchObject({
          phase: "ready",
          kept: { reason: "work", uncommitted: 2, stashes: 0, unpushed: 3 },
        })
        expect(fake.stopped).toEqual([SANDBOX])
        expect(world.imported).toEqual([])
        yield* keeper.sweep
        yield* keeper.sweep
        expect(fake.sandboxIds()).toEqual([SANDBOX])
        expect(fake.resumed).toEqual([])

        yield* keeper.wake(ENV)
        expect(yield* record).toMatchObject({ kept: null })
        fake.answerScript("hinacode-work-check-done", CLEAN)
        yield* world.hooks!.answered(ENV, "terminal.write")
        yield* keeper.sweep
        expect(fake.sandboxIds()).toEqual([SANDBOX])
        minutesPassed += 11
        yield* keeper.sweep
        expect(fake.sandboxIds()).toEqual([])
      }),
    ))

  it("is kept when work appears after the first check", () =>
    run(({ keeper, world, fake, record }) =>
      Effect.gen(function* () {
        world.threads = [settled()]
        world.changeWhileFallingAsleep = () =>
          fake.answerScript("hinacode-work-check-done", `1\t0\t0\t${FINGERPRINT}\t/home/user/app\n${CLEAN}`)
        yield* keeper.sweep
        expect(yield* record).toMatchObject({ phase: "ready", kept: { reason: "work", uncommitted: 1 } })
        expect(fake.sandboxIds()).toEqual([SANDBOX])
        expect(world.imported).toEqual([])
      }),
    ))

  it("stops HinaCode on the sandbox before the last check, and starts it again on a wake", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        world.threads = [settled()]
        yield* keeper.sweep
        const stopped = fake.commands.findIndex((command) => command.includes("systemctl stop hinacode"))
        const checks = fake.commands.flatMap((command, index) =>
          command.includes("hinacode-work-check-done") ? [index] : [],
        )
        expect(stopped).toBeGreaterThan(checks[0]!)
        expect(checks.at(-1)).toBeGreaterThan(stopped)
      }),
    ))

  it("goes on when a message arrives while it is being stored", () =>
    run(({ keeper, world, fake, record }) =>
      Effect.gen(function* () {
        world.threads = [settled()]
        world.onImport = () => {
          world.messageWaits = true
        }
        yield* keeper.sweep
        expect(fake.sandboxIds()).toEqual([SANDBOX])
        expect(yield* record).toMatchObject({ kept: null })
        yield* world.hooks!.offlineMutation(ENV, "threads.send")
        expect(world.reconnected).toEqual([ENV])
        expect(fake.commands.at(-1)).toContain("systemctl start hinacode")
      }),
    ))

  it("is woken and stored after a crash between its sleep and the copy", () =>
    run(
      ({ keeper, world, fake }) =>
        Effect.gen(function* () {
          world.threads = [settled()]
          world.sleeping.add(ENV)
          world.connected = false
          yield* keeper.sweep
          expect(world.reconnected).toEqual([ENV])
          yield* keeper.sweep
          expect(fake.sandboxIds()).toEqual([])
          expect(world.imported).toHaveLength(1)
        }),
      { state: "archived" },
    ))

  it("waits for a worktree that is still being removed", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        world.threads = [settled()]
        fake.answerScriptOnce("hinacode-work-check-done", "", 1)
        yield* keeper.sweep
        expect(fake.sandboxIds()).toEqual([])
      }),
    ))

  it("does not count what the template already held", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        const line = `1\t0\t4\t${FINGERPRINT}\t/home/user/.dotfiles`
        yield* SandboxRecords.use((records) => records.patch(LINK, { baseline: [line] }))
        world.threads = [settled()]
        fake.answerScript("hinacode-work-check-done", `${line}\n${CLEAN}`)
        yield* keeper.sweep
        expect(fake.sandboxIds()).toEqual([])
      }),
    ))

  it.each<[string, (world: World, fake: FakeBoat) => void]>([
    ["the check for unsaved work fails", (_, fake) => fake.answerScript("hinacode-work-check-done", "", 1)],
    ["the check answers something else", (_, fake) => fake.answerScript("hinacode-work-check-done", "ok\n")],
    ["its HinaCode cannot hand the thread over", (_, fake) => fake.answerScript("hinacode export", "", 1)],
    ["its HinaCode answers something else", (_, fake) => fake.answerScript("hinacode export", "{}")],
    ["this machine cannot store the thread", (world) => void (world.importFails = true)],
  ])("is kept when %s", (_, breakIt) =>
    run(({ keeper, world, fake, record }) =>
      Effect.gen(function* () {
        world.threads = [settled()]
        breakIt(world, fake)
        yield* keeper.sweep
        yield* keeper.sweep
        expect(fake.sandboxIds()).toEqual([SANDBOX])
        expect(fake.stopped).toEqual([SANDBOX])
        expect(yield* record).toMatchObject({ phase: "ready", kept: { reason: "failed" } })
        expect(world.removed).toEqual([])
      }),
    ),
  )

  it("is not deleted when it is reopened while it is being stored", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        world.threads = [settled()]
        world.changeWhileFallingAsleep = () => {
          world.threads = [threadOf()]
        }
        yield* keeper.sweep
        expect(fake.sandboxIds()).toEqual([SANDBOX])
        expect(world.imported).toEqual([])
      }),
    ))
})

describe("the limit on running sandboxes", () => {
  const withOther = (fake: FakeBoat) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      fake.seedSandbox(OTHER_SANDBOX, "ready", { hinacode: "thread", "hinacode-link": "record-2" })
      yield* sql`INSERT INTO environment ${sql.insert({ id: OTHER_ENV, name: "other", host: "fake", port: 443, createdAt: minutesAgo(600) })}`
      yield* sql`INSERT INTO sandbox_machine ${sql.insert({ id: "record-2", provider: "boat", sandboxId: OTHER_SANDBOX, environmentId: OTHER_ENV, use: "thread", phase: "ready", createdAt: minutesAgo(600) })}`
    })
  const fresh = { provider: "boat", projectId: null, sandboxId: null, environmentId: null } as const
  const limitTo = (maxRunning: number) =>
    Settings.Settings.use((settings) => settings.set({ sandboxes: { maxRunning } }))
  const claim = (keeper: typeof SandboxKeeper.Service) => keeper.withRoom(Effect.succeed("started"))

  it("lets a sandbox start below it, and stops nothing", () =>
    run(({ keeper, fake }) =>
      Effect.gen(function* () {
        yield* withOther(fake)
        yield* limitTo(3)
        expect(yield* claim(keeper)).toBe("started")
        expect(fake.stopped).toEqual([])
      }),
    ))

  it("stops the sandbox that has been idle longest to make room", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        yield* withOther(fake)
        yield* limitTo(2)
        world.threads = [threadOf({ updatedAt: minutesAgo(3) })]
        world.otherThreads = [threadOf({ id: "other", updatedAt: minutesAgo(8) })]
        expect(yield* claim(keeper)).toBe("started")
        expect(fake.stopped).toEqual([OTHER_SANDBOX])
      }),
    ))

  it("refuses with a reason when every sandbox is busy or was used a moment ago", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        yield* withOther(fake)
        yield* limitTo(2)
        world.threads = [threadOf({ status: "running" })]
        world.otherThreads = [threadOf({ id: "other", updatedAt: minutesAgo(0) })]
        const error = yield* Effect.flip(claim(keeper))
        expect(error.message).toContain("2 cloud sandboxes are running, the limit is 2")
        expect(fake.stopped).toEqual([])
      }),
    ))

  it("counts a sandbox that is being started, and not a machine from Settings or a stopped one", () =>
    run(({ keeper, fake }) =>
      Effect.gen(function* () {
        const records = yield* SandboxRecords
        yield* limitTo(1)
        yield* keeper.stop(ENV)
        fake.seedSandbox("machine", "ready", { hinacode: "machine" })
        yield* records.add({ ...fresh, sandboxId: "machine", use: "machine", phase: "ready" })
        yield* keeper.withRoom(records.add({ ...fresh, use: "thread", phase: "starting" }))
        expect((yield* Effect.flip(claim(keeper))).message).toContain("the limit is 1")
      }),
    ))

  it("does not count a start that failed", () =>
    run(({ keeper }) =>
      Effect.gen(function* () {
        const records = yield* SandboxRecords
        yield* limitTo(1)
        yield* keeper.stop(ENV)
        const failed = yield* records.add({ ...fresh, use: "thread", phase: "starting" })
        records.inHand.delete(failed.id)
        expect(yield* claim(keeper)).toBe("started")
      }),
    ))

  it("still lets boat start one when another provider does not answer", () =>
    run(({ keeper }) =>
      Effect.gen(function* () {
        const records = yield* SandboxRecords
        yield* records.add({ ...fresh, provider: "instabox", sandboxId: "box", use: "thread", phase: "ready" })
        expect(yield* claim(keeper)).toBe("started")
      }),
    ))

  it("still counts what is running when boat does not answer", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        yield* limitTo(1)
        world.threads = [threadOf({ status: "running" })]
        fake.failLists()
        expect((yield* Effect.flip(claim(keeper))).message).toContain("the limit is 1")
      }),
    ))

  it("does not stop a kept sandbox that was started to push its work", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        yield* limitTo(1)
        world.threads = [settled()]
        fake.answerScript("hinacode-work-check-done", `2\t0\t3\t${FINGERPRINT}\t/home/user/app\n${CLEAN}`)
        yield* keeper.sweep
        yield* keeper.wake(ENV)
        minutesPassed = 2
        const stopped = fake.stopped.length
        yield* Effect.flip(claim(keeper))
        expect(fake.stopped).toHaveLength(stopped)
      }),
    ))

  it("stops nothing when that would still not make room", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        yield* withOther(fake)
        yield* limitTo(1)
        world.threads = [threadOf({ status: "running" })]
        world.otherThreads = [threadOf({ id: "other", updatedAt: minutesAgo(8) })]
        yield* Effect.flip(claim(keeper))
        expect(fake.stopped).toEqual([])
      }),
    ))

  it("holds for a message that wakes a sandbox, and the message is told why", () =>
    run(({ keeper, world, fake }) =>
      Effect.gen(function* () {
        yield* keeper.stop(ENV)
        yield* withOther(fake)
        yield* limitTo(1)
        world.otherThreads = [threadOf({ id: "other", status: "running" })]
        const error = yield* Effect.flip(world.hooks!.offlineMutation(ENV, "threads.send"))
        expect(error.message).toContain("raise the limit")
        expect(world.power.slice(-2)).toEqual(["starting", "stopped"])
        expect(fake.resumed).toEqual([])
        world.otherThreads = [threadOf({ id: "other" })]
        yield* world.hooks!.offlineMutation(ENV, "threads.send")
        expect(fake.resumed).toHaveLength(1)
        expect(fake.stopped.at(-1)).toBe(OTHER_SANDBOX)
      }),
    ))
})

describe("a sandbox left behind", () => {
  it("is deleted when a crash cut its start short", () =>
    run(
      ({ keeper, fake, record, world }) =>
        Effect.gen(function* () {
          yield* keeper.sweep
          expect(fake.sandboxIds()).toEqual([])
          expect(world.removed).toEqual([ENV])
          expect(yield* record).toBeUndefined()
        }),
      { phase: "starting" },
    ))

  it("is found by its label when the crash came before its id was saved", () =>
    run(
      ({ keeper, fake, record }) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE sandbox_machine SET sandbox_id = NULL, environment_id = NULL`
          yield* keeper.sweep
          expect(fake.sandboxIds()).toEqual([])
          expect(yield* record).toBeUndefined()
        }),
      { phase: "starting" },
    ))

  it("is left alone while this process is still starting it", () =>
    run(
      ({ keeper, fake }) =>
        Effect.gen(function* () {
          yield* SandboxRecords.use((records) => Effect.sync(() => records.inHand.add(LINK)))
          yield* keeper.sweep
          expect(fake.sandboxIds()).toEqual([SANDBOX])
        }),
      { phase: "starting" },
    ))

  it("is left alone when its start finishes while the sweep is on its way to it", () =>
    run(
      ({ keeper, world, fake, record }) =>
        Effect.gen(function* () {
          world.startsDuringSweep = true
          yield* keeper.sweep
          expect(fake.sandboxIds()).toEqual([SANDBOX])
          expect(world.removed).toEqual([])
          expect(yield* record).toMatchObject({ phase: "ready" })
        }),
      { phase: "starting" },
    ))

  it("is deleted on the next sweep when the first deletion did not finish", () =>
    run(
      ({ keeper, fake, record }) =>
        Effect.gen(function* () {
          yield* keeper.sweep
          expect(fake.sandboxIds()).toEqual([])
          expect(yield* record).toBeUndefined()
        }),
      { phase: "deleting" },
    ))

  it.each<[string, Parameters<typeof run>[1]]>([
    ["a machine from Settings", { use: "machine" }],
    ["a one-shot sandbox", { use: "oneShot" }],
    ["a sandbox without HinaCode's label", { phase: "deleting", label: null }],
    ["a sandbox labelled as a machine", { phase: "deleting", label: "machine" }],
  ])("never deletes %s", (_, seed) =>
    run(
      ({ keeper, world, fake }) =>
        Effect.gen(function* () {
          fake.seedSandbox("tiny-vm", "ready", { hinacode: "1" })
          fake.seedSandbox("someone-elses", "ready", { hinacode: "thread", "hinacode-link": "unknown" })
          world.threads = [settled()]
          yield* keeper.sweep
          expect(fake.sandboxIds()).toEqual([SANDBOX, "tiny-vm", "someone-elses"])
          expect(fake.stopped).toEqual([])
        }),
      seed,
    ),
  )
})
