import { constants, generateKeyPairSync, privateDecrypt } from "node:crypto"
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { describe, expect, it } from "vitest"
import * as Db from "../../db/client.ts"
import { type RpcMethod, RpcMethods } from "../../../shared/contract.ts"
import type {
  BoatMachineCreate,
  Environment,
  RelayAccountStatus,
  RelayStatus,
  SandboxSettings,
  SandboxThread,
  Thread,
} from "../../../shared/domain.ts"
import { encodeKey, generateKeyPair } from "../../../shared/noise.ts"
import { parsePairingUrl } from "../../../shared/remote.ts"
import { DEFAULT_RELAY_SERVICE_URL } from "../../remote/relay.ts"
import { layer as boatLayer } from "../boat/Boat.ts"
import { API_KEY, type FakeBoat, withFake } from "../boat/testing.ts"
import { Environments, type ForwardedCall } from "../Environments.ts"
import { makeEventsLayer } from "../Events.ts"
import { GitHub } from "../GitHub.ts"
import { Projects } from "../Projects.ts"
import * as Settings from "../Settings.ts"
import { layer as instaboxLayer } from "../instabox/Instabox.ts"
import {
  API_KEY as INSTABOX_API_KEY,
  type FakeInstabox,
  HOST_KEY as INSTABOX_HOST_KEY,
  withFakeInstabox,
} from "../instabox/testing.ts"
import { RelayAccount } from "../RelayAccount.ts"
import * as Secrets from "../Secrets.ts"
import { SourceControl } from "../SourceControl.ts"
import { ThreadTransfer } from "../ThreadTransfer.ts"
import { decodeTar } from "../tinyVm/tar.ts"
import { layer as recordsLayer } from "./records.ts"
import { layer as keeperLayer } from "./SandboxKeeper.ts"
import { Sandboxes, layer as sandboxesLayer } from "./Sandboxes.ts"

const HOST_KEY = encodeKey(generateKeyPair().publicKey)

const PAIR_OUTPUT = [
  "HinaCode cloud 0.3.0",
  "Pair a desktop: Settings > Connections > Add environment, with one of:",
  `  hinacode://connect?host=127.0.0.1&port=48081&key=${HOST_KEY}&secret=cloud-secret`,
  "",
].join("\n")

const boatCreate = {
  name: "agents",
  type: "small",
  from: "",
  environment: "base",
  autoStopHours: 2,
  noEnv: false,
  snapshots: true,
  monitoring: true,
  setupScript: "",
} satisfies BoatMachineCreate

const create = { provider: "boat", ...boatCreate } as const

const instaboxCreate = {
  provider: "instabox",
  name: "Build Box",
  from: { template: "agent-browser" },
  secrets: true,
  setupScript: "",
} as const

const threadInput = (fields: Partial<SandboxThread> = {}): SandboxThread => ({
  use: "thread",
  repository: "acme/app",
  projectName: "app",
  setupScript: null,
  create,
  ...fields,
})

const CLOUD_ID = "cloud-1"

const localProjects = [
  { id: "local-app", name: "app", repository: "acme/app", setupScript: "pnpm i" },
  { id: "local-notes", name: "notes", setupScript: null },
]

const fakeProjects = Layer.succeed(
  Projects,
  Projects.of({
    get: (id: string) => Effect.succeed(localProjects.find((project) => project.id === id)),
    listWithRepositories: Effect.succeed(localProjects),
  } as unknown as typeof Projects.Service),
)

interface FakeCloud {
  readonly added: Array<{ name: string; pairingUrl: string }>
  readonly forwarded: Array<ForwardedCall>
  readonly reconnected: Array<string>
  readonly removed: Array<string>
  readonly approvedLinks: Array<string>
  failing: RpcMethod | null
  failureTag: string
  failureMessage: string
  threads: ReadonlyArray<Partial<Thread>>
  relayStatus: RelayStatus
  approveResult: boolean
  onApproveLink?: (userCode: string, cloud: FakeCloud) => void
}

const signedInStatus = (serviceUrl = DEFAULT_RELAY_SERVICE_URL): RelayAccountStatus => ({
  state: "signedIn",
  serviceUrl,
  environmentId: "desktop-1",
  name: "Kalan",
  email: "kalan@example.com",
  avatar: null,
  machines: 0,
  syncedAt: null,
  error: null,
})

const threadOf = (fields: Partial<Thread>) => ({
  id: "thread-1",
  projectId: "project-1",
  worktreeId: null,
  title: "t",
  provider: "claude",
  model: "claude-sonnet-5-5",
  effort: null,
  fastMode: false,
  accessMode: "full",
  accountId: null,
  providerSessionId: null,
  status: "idle",
  usageLimit: null,
  sortIndex: 0,
  pinnedAt: null,
  queue: [],
  createdBy: "user",
  createdAt: "2026-11-07T00:00:00.000Z",
  updatedAt: "2026-11-07T00:00:00.000Z",
  ...fields,
})

const insertEnvironment = (id: string, name: string) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql`INSERT INTO environment ${sql.insert({ id, name, host: "fake", port: 443, createdAt: "2026-11-07T00:00:00.000Z" })}`.pipe(
      Effect.asVoid,
    ),
  ).pipe(Effect.orDie)

const fakeEnvironments = (cloud: FakeCloud) =>
  Layer.effect(
    Environments,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      return Environments.of({
        add: (input: { readonly name: string; readonly pairingUrl: string }) =>
          Effect.gen(function* () {
            cloud.added.push(input)
            const id = `cloud-${cloud.added.length}`
            yield* insertEnvironment(id, input.name)
            return { id, name: input.name } as Environment
          }),
        forward: (_id: string, call: ForwardedCall) => {
          cloud.forwarded.push(call)
          if (call.method === cloud.failing)
            return Effect.succeed({ error: { tag: cloud.failureTag, message: cloud.failureMessage } })
          if (call.method === "remote.status")
            return Effect.succeed({
              result: { listening: true, listenError: null, connected: 1, relay: cloud.relayStatus },
            })
          if (call.method === "threads.create")
            return Effect.succeed({ result: threadOf({ id: "worker-1", projectId: "project-2" }) })
          if (call.method === "threads.steer") return Effect.succeed({ result: undefined })
          if (call.method === "threads.draft")
            return Effect.succeed({ result: threadOf({ id: "draft-2", projectId: "project-2", status: "draft" }) })
          if (call.method === "threads.list") return Effect.succeed({ result: cloud.threads.map(threadOf) })
          return Effect.succeed({
            result: {
              id: "project-2",
              name: "app",
              rootPath: "/home/user/app",
              setupScript: "pnpm i",
              createdAt: "2026-11-07T00:00:00.000Z",
              updatedAt: "2026-11-07T00:00:00.000Z",
              environmentId: CLOUD_ID,
            },
          })
        },
        remove: (id: string) =>
          Effect.gen(function* () {
            cloud.removed.push(id)
            yield* sql`DELETE FROM environment WHERE id = ${id}`.pipe(Effect.orDie)
          }),
        reconnect: (id: string) => Effect.sync(() => void cloud.reconnected.push(id)),
        setPower: () => Effect.void,
        list: Effect.succeed({ clouds: [] }),
        sleeping: Effect.succeed(new Set<string>()),
        hook: () => Effect.void,
      } as unknown as typeof Environments.Service)
    }),
  )

const emptyHome = mkdtempSync(join(tmpdir(), "hinacode-sandboxes-home-"))
const boatEnv = (fake: FakeBoat, home = emptyHome) => ({
  BOAT_API_KEY: API_KEY,
  BOAT_API_BASE: fake.baseUrl,
  HOME: home,
})
const instaboxEnv = (fake: FakeInstabox) => ({ INSTABOX_API_KEY, INSTABOX_API_BASE: fake.baseUrl, HOME: emptyHome })

const skill = (dir: string) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "SKILL.md"), "---\nname: x\n---\n")
}

const fakeRelayAccount = (status: RelayAccountStatus, cloud: FakeCloud) =>
  Layer.succeed(
    RelayAccount,
    RelayAccount.of({
      status: Effect.succeed(status),
      approveOwnLink: (userCode: string) =>
        Effect.sync(() => {
          cloud.approvedLinks.push(userCode)
          if (cloud.approveResult) cloud.onApproveLink?.(userCode, cloud)
          return cloud.approveResult
        }),
    } as unknown as typeof RelayAccount.Service),
  )

interface RunOptions {
  readonly github?: Partial<typeof GitHub.Service>
  readonly relayAccount?: RelayAccountStatus
  readonly relayStatus?: RelayStatus
  readonly approveResult?: boolean
  readonly onApproveLink?: (userCode: string, cloud: FakeCloud) => void
}

const runSandboxes = <A, E>(
  env: Readonly<Record<string, string>>,
  use: (
    sandboxes: typeof Sandboxes.Service,
    cloud: FakeCloud,
  ) => Effect.Effect<A, E, SqlClient.SqlClient | Settings.Settings>,
  options: RunOptions = {},
) => {
  const cloud: FakeCloud = {
    added: [],
    forwarded: [],
    reconnected: [],
    removed: [],
    approvedLinks: [],
    failing: null,
    failureTag: "Failed",
    failureMessage: "boom",
    threads: [],
    relayStatus: options.relayStatus ?? { state: "off" },
    approveResult: options.approveResult ?? true,
    onApproveLink: options.onApproveLink,
  }
  const layer = sandboxesLayer(env).pipe(
    Layer.provide(keeperLayer),
    Layer.provideMerge(recordsLayer),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(SourceControl, {}),
        Layer.mock(GitHub, options.github ?? {}),
        Layer.mock(ThreadTransfer, {}),
        makeEventsLayer(() => {}),
        fakeEnvironments(cloud),
        fakeRelayAccount(options.relayAccount ?? { state: "signedOut" }, cloud),
        boatLayer(env, { pollSeconds: 0.01 }),
        instaboxLayer(env),
        fakeProjects,
      ),
    ),
    Layer.provideMerge(Settings.layer(mkdtempSync(join(tmpdir(), "hinacode-sandboxes-settings-")))),
    Layer.provide(Secrets.layer),
    Layer.provideMerge(Db.layer(":memory:")),
    Layer.provide(Layer.mergeAll(NodeServices.layer, Secrets.noKeyring)),
  )
  const seedProjects = Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(
      localProjects,
      ({ id, name }) =>
        sql`INSERT INTO project ${sql.insert({ id, name, rootPath: `/repo/${name}`, createdAt: "2026-11-07T00:00:00.000Z", updatedAt: "2026-11-07T00:00:00.000Z" })}`,
    ),
  )
  return Effect.runPromise(
    Effect.andThen(
      seedProjects,
      Sandboxes.use((sandboxes) => use(sandboxes, cloud)),
    ).pipe(Effect.provide(layer)),
  ).then((result) => ({ result, added: cloud.added, cloud }))
}

const installScript = (commands: ReadonlyArray<string>) =>
  commands.find((command) => command.includes("hinacode pair")) ?? ""

describe("Sandboxes on boat", () => {
  it("asks for a key before offering create options", async () => {
    await withFake(async () => {
      const { result } = await runSandboxes({}, (sandboxes) => sandboxes.options("boat"))
      expect(result).toEqual({ provider: "boat", configured: false })
    })
  })

  it("lists live sandboxes, and offers environments and ready snapshots", async () => {
    await withFake(async (fake) => {
      fake.seedSandbox("sb-live", "ready")
      fake.seedSandbox("sb-gone", "cancelled")
      const { result } = await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.all([sandboxes.list, sandboxes.options("boat")]),
      )
      const [accounts, options] = result
      expect(accounts.find((account) => account.provider === "boat")).toMatchObject({
        status: "ready",
        sandboxes: [{ provider: "boat", id: "sb-live", name: "seeded", state: "running", environmentId: null }],
      })
      expect(options).toEqual({
        provider: "boat",
        configured: true,
        environments: [
          { name: "base", isDefault: true },
          { name: "demo", isDefault: false },
          { name: "no-github", isDefault: false },
          { name: "customers", isDefault: false },
          { name: "own-token", isDefault: false },
        ],
        snapshots: ["tpl"],
      })
    })
  })

  it("creates a sandbox, starts HinaCode in it and pairs through its public URL", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { added } = await runSandboxes(boatEnv(fake), (sandboxes) => sandboxes.connect({ create }))
      expect(fake.createBodies[0]).toMatchObject({
        type: "small",
        ttlSeconds: 7200,
        name: "agents",
        environment: "base",
        labels: { hinacode: "machine" },
      })
      expect(installScript(fake.commands)).toContain("--host 127.0.0.1")
      expect(fake.hostBodies).toEqual([{ port: 48081, public: true, localhost: true }])
      expect(added).toHaveLength(1)
      expect(parsePairingUrl(added[0]!.pairingUrl)).toEqual({
        hosts: ["sb-created-1-48081.boat.dev"],
        port: 443,
        relay: "sb-created-1-48081.boat.dev",
        key: HOST_KEY,
        secret: "cloud-secret",
      })
    })
  })

  it("installs the package HINACODE_BOAT_PACKAGE names instead of the npm release", async () => {
    await withFake(async (fake) => {
      fake.seedSandbox("sb-live", "ready")
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const tarball = join(mkdtempSync(join(tmpdir(), "hinacode-dev-package-")), "hinacode.tgz")
      writeFileSync(tarball, "dev-package-bytes")
      await runSandboxes({ ...boatEnv(fake), HINACODE_BOAT_PACKAGE: tarball }, (sandboxes) =>
        sandboxes.connect({ sandbox: { provider: "boat", id: "sb-live" } }),
      )
      expect(fake.files.get("/tmp/hinacode-dev.tgz")?.toString()).toBe("dev-package-bytes")
      const script = installScript(fake.commands)
      expect(script).toContain("npm install -g /tmp/hinacode-dev.tgz")
      expect(script).toContain("HINACODE_SERVE_AUTO_UPDATE=0")
    })
  })

  it("starts a thread's stopped sandbox when its machine is reconnected", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { cloud } = await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.gen(function* () {
          yield* sandboxes.forThread(threadInput())
          fake.seedSandbox(fake.sandboxIds()[0]!, "archived", { hinacode: "thread" })
          yield* sandboxes.reconnect(CLOUD_ID)
        }),
      )
      expect(fake.resumed).toHaveLength(1)
      expect(cloud.reconnected).toEqual([CLOUD_ID])
    })
  })

  it("opens SSH on a running sandbox, and says why a stopped one has none", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.gen(function* () {
          yield* sandboxes.forThread(threadInput())
          const id = fake.sandboxIds()[0]!
          expect(yield* sandboxes.sshAuthorizer("not-a-sandbox")).toBeNull()
          const authorize = (yield* sandboxes.sshAuthorizer(CLOUD_ID))!
          fake.seedSandbox(id, "ready", { hinacode: "thread" })
          expect(yield* authorize("ssh-ed25519 key")).toMatchObject({ host: "203.0.113.7", port: 19067 })
          fake.seedSandbox(id, "archived", { hinacode: "thread" })
          expect((yield* Effect.flip(authorize("ssh-ed25519 key"))).message).toBe(
            "The sandbox is stopped. Start it, then try again.",
          )
        }),
      )
    })
  })

  it("resumes a stopped sandbox and keeps its auto-stop", async () => {
    await withFake(async (fake) => {
      fake.seedSandbox("sb-old", "archived")
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      await runSandboxes(boatEnv(fake), (sandboxes) =>
        sandboxes.connect({ sandbox: { provider: "boat", id: "sb-old" } }),
      )
      expect(fake.resumed).toEqual([{}])
      expect(fake.createBodies).toEqual([])
    })
  })

  it("reports the script's output when HinaCode does not start", async () => {
    await withFake(async (fake) => {
      fake.seedSandbox("sb-live", "ready")
      fake.setMachineOutput({ stdout: "", stderr: "npm ERR! network", exitCode: 1 })
      const { result } = await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.flip(sandboxes.connect({ sandbox: { provider: "boat", id: "sb-live" } })),
      )
      expect(result._tag).toBe("SandboxMachineError")
      expect(result.message).toContain("npm ERR! network")
      expect(fake.sandboxIds()).toEqual(["sb-live"])
    })
  })

  it("keeps the pairing secret out of the error when HinaCode does not start", async () => {
    await withFake(async (fake) => {
      fake.seedSandbox("sb-live", "ready")
      const leaked = ["pairing", "credential", "7f3a"].join("-")
      const journal = [
        "hinacode serve did not start",
        "Nov 17 10:00:00 boat bash[42]: HinaCode cloud 0.3.0",
        `Nov 17 10:00:00 boat bash[42]:   hinacode://connect?host=127.0.0.1&port=48081&key=${HOST_KEY}&secret=${leaked}`,
        `Nov 17 10:00:00 boat bash[42]:   http://127.0.0.1:48081/?token=${leaked} open in a browser`,
        "Nov 17 10:00:01 boat systemd[1]: hinacode.service: Main process exited",
      ].join("\n")
      fake.setMachineOutput({ stdout: "", stderr: journal, exitCode: 1 })
      const { result } = await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.flip(sandboxes.connect({ sandbox: { provider: "boat", id: "sb-live" } })),
      )
      expect(result._tag).toBe("SandboxMachineError")
      expect(result.message).toContain("Main process exited")
      expect(result.message).not.toContain(leaked)
      expect(result.message).toContain("secret=REDACTED")
      expect(result.message).toContain("token=REDACTED")
      expect(installScript(fake.commands)).toMatch(/journalctl[^\n]*\| sed /)
    })
  })

  it("removes the sandbox it created when HinaCode does not start on it", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: "", stderr: "npm ERR! network", exitCode: 1 })
      const { result } = await runSandboxes(boatEnv(fake), (sandboxes) => Effect.flip(sandboxes.connect({ create })))
      expect(result._tag).toBe("SandboxMachineError")
      expect(fake.lastCreatedId()).toBe("sb-created-1")
      expect(fake.sandboxIds()).toEqual([])
    })
  })

  it("removes a thread's sandbox when HinaCode does not start on it", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: "", stderr: "npm ERR! network", exitCode: 1 })
      const { cloud } = await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.flip(sandboxes.forThread(threadInput())),
      )
      expect(cloud.added).toEqual([])
      expect(fake.sandboxIds()).toEqual([])
    })
  })

  it.each(["projects.clone", "projects.fetch", "threads.draft"] as const)(
    "removes a thread's sandbox and its machine when %s fails",
    async (method) => {
      await withFake(async (fake) => {
        fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
        const { result, cloud } = await runSandboxes(boatEnv(fake), (sandboxes, stub) => {
          stub.failing = method
          return Effect.flip(sandboxes.forThread(threadInput()))
        })
        expect(result._tag).toBe("SandboxMachineError")
        expect(cloud.removed).toEqual([CLOUD_ID])
        expect(fake.sandboxIds()).toEqual([])
      })
    },
  )

  it("creates a thread's sandbox, clones the repository there and answers a draft on that machine's project", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { result, cloud } = await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.all([
          sandboxes.forThread(threadInput({ repository: "acme/app/web", setupScript: "pnpm i" })),
          sandboxes.list,
        ]),
      )
      const [draft, accounts] = result
      expect(fake.createBodies[0]).toMatchObject({ labels: { hinacode: "thread" } })
      const [clone] = cloud.forwarded
      expect(clone?.method).toBe("projects.clone")
      expect(Schema.decodeUnknownSync(RpcMethods["projects.clone"].request)(clone?.payload)).toMatchObject({
        repository: { owner: "acme", name: "app" },
        rootPath: "~/app",
        name: "app",
        setupScript: "pnpm i",
      })
      expect(cloud.forwarded[2]).toEqual({ method: "threads.draft", payload: { projectId: "project-2" } })
      expect(draft).toMatchObject({ id: "draft-2", projectId: "project-2" })
      expect(cloud.removed).toEqual([])
      expect(fake.sandboxIds()).toEqual(["sb-created-1"])
      expect(accounts.find((account) => account.provider === "boat")).toMatchObject({
        sandboxes: [{ id: "sb-created-1", use: "thread", environmentId: CLOUD_ID }],
      })
    })
  })

  it("starts a thread on a sandbox made from the settings, with the project's repository and the prompt", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { result, cloud } = await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.gen(function* () {
          yield* Settings.Settings.use((settings) =>
            settings.set({ sandboxes: { snapshot: "tpl", size: "large", environment: "demo", autoStopHours: 3 } }),
          )
          return yield* sandboxes.startThread({
            projectId: "local-app",
            options: { title: "Fix login", createdBy: "thread:bot-1" },
            prompt: "Fix the flaky login test",
          })
        }),
      )
      expect(fake.createBodies).toMatchObject([
        { type: "large", from: "tpl", environment: "demo", ttlSeconds: 3 * 3600, labels: { hinacode: "thread" } },
      ])
      expect(cloud.forwarded).toMatchObject([
        { method: "projects.clone", payload: { repository: { owner: "acme", name: "app" }, setupScript: "pnpm i" } },
        { method: "projects.fetch", payload: { id: "project-2" } },
        {
          method: "threads.create",
          payload: { projectId: "project-2", title: "Fix login", createdBy: "thread:bot-1" },
        },
        {
          method: "threads.steer",
          payload: { threadId: "worker-1", text: "Fix the flaky login test", by: "thread:bot-1" },
        },
      ])
      expect(result).toMatchObject({ thread: { id: "worker-1" }, machine: { id: CLOUD_ID } })
    })
  })

  it("puts a draft's branch on its pushed commit before the thread begins, or removes the sandbox", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const start = { projectId: "local-app", branch: "feat/login", secrets: [], files: [] }
      const options = {
        provider: "claude",
        model: "claude-opus-5-5",
        effort: null,
        fastMode: false,
        accessMode: "full",
      } as const
      const { result, cloud } = await runSandboxes(boatEnv(fake), (sandboxes) => {
        fake.answerScript("git switch", "", 1)
        return Effect.flip(sandboxes.draftThread({ ...start, options }))
      })
      expect(result.message).toContain('could not check out "feat/login"')
      expect(cloud.forwarded.map(({ method }) => method)).toEqual(["projects.clone", "projects.fetch"])
      expect(fake.sandboxIds()).toEqual([])
    })
  })

  it("removes a thread sandbox that came without the account's logins, and names its snapshot", async () => {
    await withFake(async (fake) => {
      fake.withholdLogins()
      const { result } = await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.gen(function* () {
          yield* Settings.Settings.use((settings) => settings.set({ sandboxes: { snapshot: "tpl" } }))
          return yield* Effect.flip(sandboxes.startThread({ projectId: "local-app", options: {}, prompt: "x" }))
        }),
      )
      expect(result.message).toContain('The snapshot "tpl" was saved without them')
      expect(fake.sandboxIds()).toEqual([])
      expect(installScript(fake.commands)).toBe("")
    })
  })

  it("says which start limit of the boat account is used up and when it opens again", async () => {
    await withFake(async (fake) => {
      const start = (sandboxes: Sandboxes["Service"]) =>
        Effect.flip(sandboxes.startThread({ projectId: "local-app", options: {}, prompt: "x" }))
      const refusal = async (code: string, details: Readonly<Record<string, unknown>> = {}) => {
        fake.refuseStarts(code, details)
        return (await runSandboxes(boatEnv(fake), start)).result.message
      }
      expect(await refusal("rate_limited", { window: "hour", limit: 60, retryAfterSeconds: 1500 })).toContain(
        "Your boat account used all 60 sandbox starts for this hour. Try again in 25 min.",
      )
      expect(await refusal("rate_limited", { window: "day", limit: 200, retryAfterSeconds: 30_000 })).toContain(
        "used all 200 sandbox starts for this day. Try again in 9 h.",
      )
      expect(await refusal("limit_reached")).toContain("runs no more sandboxes at once")
      expect(await refusal("ip_rate_limit_exceeded")).toContain("Wait a moment and try again")
    })
  })

  it("names a missing snapshot and starts no sandbox from another image", async () => {
    await withFake(async (fake) => {
      const { result } = await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.gen(function* () {
          yield* Settings.Settings.use((settings) => settings.set({ sandboxes: { snapshot: "gone" } }))
          return [
            yield* Effect.flip(sandboxes.startThread({ projectId: "local-app", options: {}, prompt: "x" })),
            yield* Effect.flip(sandboxes.forThread(threadInput({ create: { ...create, from: "gone" } }))),
          ]
        }),
      )
      for (const error of result) expect(error.message).toContain('no ready snapshot named "gone"')
      expect(result[0]!.message).toContain("Ready snapshots: tpl")
      expect(fake.createBodies).toEqual([])
    })
  })

  it("starts no sandbox for a project without a GitHub origin", async () => {
    await withFake(async (fake) => {
      const { result } = await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.flip(sandboxes.startThread({ projectId: "local-notes", options: {}, prompt: "x" })),
      )
      expect(result.message).toContain("no GitHub origin")
      expect(fake.createBodies).toEqual([])
    })
  })

  it("removes the sandbox when the thread's first prompt does not reach it", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { cloud } = await runSandboxes(boatEnv(fake), (sandboxes, stub) => {
        stub.failing = "threads.steer"
        return Effect.flip(sandboxes.startThread({ projectId: "local-app", options: {}, prompt: "x" }))
      })
      expect(cloud.removed).toEqual([CLOUD_ID])
      expect(fake.sandboxIds()).toEqual([])
    })
  })

  it("sends the prompt last, after the sandbox linked to the relay", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { cloud } = await runSandboxes(
        boatEnv(fake),
        (sandboxes) => sandboxes.startThread({ projectId: "local-app", options: {}, prompt: "x" }),
        {
          relayAccount: signedInStatus(),
          relayStatus: { state: "linking", userCode: "WDJB-MJHT", url: "https://relay.hinacode.app/link" },
          onApproveLink: (_, stub) => {
            stub.relayStatus = { state: "connected", hostname: "abc123.hinacode.app" }
          },
        },
      )
      expect(cloud.approvedLinks).toEqual(["WDJB-MJHT"])
      const methods = cloud.forwarded.map(({ method }) => method)
      expect(methods.slice(-2)).toEqual(["threads.create", "threads.steer"])
      expect(methods.lastIndexOf("remote.status")).toBeLessThan(methods.indexOf("threads.create"))
    })
  })

  it("keeps the sandbox when its prompt may have arrived", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { result, cloud } = await runSandboxes(boatEnv(fake), (sandboxes, stub) => {
        stub.failing = "threads.steer"
        stub.failureTag = "Timeout"
        return Effect.flip(sandboxes.startThread({ projectId: "local-app", options: {}, prompt: "x" }))
      })
      expect(result.message).toContain("Thread worker-1 is on the sandbox")
      expect(cloud.removed).toEqual([])
      expect(fake.sandboxIds()).toEqual(["sb-created-1"])
    })
  })

  it("gives a new thread sandbox the desktop's own skills, following linked skill folders", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const home = mkdtempSync(join(tmpdir(), "hinacode-skills-home-"))
      skill(join(home, ".claude/skills/review"))
      skill(join(home, "elsewhere/shipping"))
      symlinkSync(join(home, "elsewhere/shipping"), join(home, ".claude/skills/shipping"))
      symlinkSync(join(home, "missing"), join(home, ".claude/skills/broken"))
      mkdirSync(join(home, ".claude/skills/notes"))
      skill(join(home, ".agents/skills/design"))

      await runSandboxes(boatEnv(fake, home), (sandboxes) => sandboxes.forThread(threadInput()))

      const [tar] = [...fake.files].filter(([path]) => path.endsWith(".tar")).map(([, bytes]) => bytes)
      const files = decodeTar(tar ?? new Uint8Array())
        .filter((entry) => entry.type === "file")
        .map((entry) => entry.path)
      expect(files.toSorted()).toEqual([
        ".agents/skills/design/SKILL.md",
        ".claude/skills/review/SKILL.md",
        ".claude/skills/shipping/SKILL.md",
      ])
      expect(fake.commands.some((command) => command.includes("-C '/home/user'"))).toBe(true)
    })
  })

  it("refuses a thread machine for a project without a GitHub repository", async () => {
    await withFake(async (fake) => {
      const { result } = await runSandboxes(boatEnv(fake), (sandboxes) =>
        Effect.flip(sandboxes.forThread(threadInput({ repository: "" }))),
      )
      expect(result._tag).toBe("SandboxMachineError")
      expect(fake.createBodies).toEqual([])
    })
  })
})

describe("a boat thread's access to GitHub", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  })
  const machineLogin = ["machine", "login", "9c1e"].join("-")
  const signedIn: Partial<typeof GitHub.Service> = {
    isPrivate: () => Effect.succeed(true),
    auth: Effect.succeed({ type: "signedIn", host: "github.com", login: "octocat" }),
    token: Effect.succeed(machineLogin),
  }
  const start = (sandboxes: typeof Sandboxes.Service) =>
    sandboxes.startThread({ projectId: "local-app", options: {}, prompt: "x" })
  const configured = (sandboxes: Partial<SandboxSettings>) =>
    Settings.Settings.use((settings) => settings.set({ sandboxes }))
  const unsealed = (commands: ReadonlyArray<string>) =>
    commands
      .flatMap((command) => command.match(/[A-Za-z0-9+/=]{512}/) ?? [])
      .map((sealed) =>
        privateDecrypt(
          { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
          Buffer.from(sealed, "base64"),
        ).toString(),
      )

  it("refuses a private repository before a sandbox starts when boat has no GitHub connection", async () => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      const { result } = await runSandboxes(boatEnv(fake), (sandboxes) => Effect.flip(start(sandboxes)), {
        github: signedIn,
      })
      expect(result._tag).toBe("BoatGitHubNotConnectedError")
      expect(result.message).toContain("https://boat.dev/dashboard?tab=environment")
      expect(fake.createBodies).toEqual([])
    })
  })

  it("starts a public repository without any GitHub access", async () => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { result } = await runSandboxes(boatEnv(fake), start, {
        github: { isPrivate: () => Effect.succeed(false) },
      })
      expect(result.thread.id).toBe("worker-1")
    })
  })

  it.each(["no-github", "customers"])(
    "keeps this machine's login from the environment %s, which withholds GitHub access",
    async (environment) => {
      await withFake(async (fake) => {
        fake.disconnectGitHub()
        const { result } = await runSandboxes(
          boatEnv(fake),
          (sandboxes) =>
            Effect.andThen(configured({ environment, sendGitHubLogin: true }), Effect.flip(start(sandboxes))),
          { github: signedIn },
        )
        expect(result._tag).toBe("BoatGitHubWithheldError")
        expect(fake.createBodies).toEqual([])
      })
    },
  )

  it("names the No env switch when that is what keeps GitHub from a private repository", async () => {
    await withFake(async (fake) => {
      const { result } = await runSandboxes(
        boatEnv(fake),
        (sandboxes) => Effect.flip(sandboxes.forThread(threadInput({ create: { ...create, noEnv: true } }))),
        { github: signedIn },
      )
      expect(result._tag).toBe("BoatNoEnvError")
      expect(result.message).toContain("Turn off No env")
      expect(fake.createBodies).toEqual([])
    })
  })

  it("starts from a snapshot, which can hold a GitHub login of its own", async () => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { result } = await runSandboxes(
        boatEnv(fake),
        (sandboxes) => Effect.andThen(configured({ snapshot: "tpl" }), start(sandboxes)),
        { github: signedIn },
      )
      expect(result.thread.id).toBe("worker-1")
    })
  })

  it("still says how to connect GitHub when the snapshot held no login", async () => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { result } = await runSandboxes(
        boatEnv(fake),
        (sandboxes, stub) => {
          stub.failing = "projects.clone"
          stub.failureMessage = "fatal: could not read Username for 'https://github.com'"
          return Effect.andThen(configured({ snapshot: "tpl" }), Effect.flip(start(sandboxes)))
        },
        { github: signedIn },
      )
      expect(result._tag).toBe("BoatGitHubNotConnectedError")
      expect(fake.sandboxIds()).toEqual([])
    })
  })

  it("starts in an environment that brings its own GitHub token", async () => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { result } = await runSandboxes(
        boatEnv(fake),
        (sandboxes) =>
          Effect.andThen(configured({ environment: "own-token", sendGitHubLogin: true }), start(sandboxes)),
        { github: signedIn },
      )
      expect(result.thread.id).toBe("worker-1")
      expect(unsealed(fake.commands)).toEqual([])
    })
  })

  it("does not send the login when the user takes the permission back during the start", async () => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      fake.answerScript("openssl genrsa", publicKey)
      let takeBack: Effect.Effect<unknown> = Effect.void
      const { result } = await runSandboxes(
        boatEnv(fake),
        (sandboxes, stub) =>
          Effect.gen(function* () {
            const settings = yield* Settings.Settings
            yield* settings.set({ sandboxes: { sendGitHubLogin: true } })
            takeBack = Effect.orDie(settings.set({ sandboxes: { sendGitHubLogin: false } }))
            stub.failing = "projects.clone"
            stub.failureMessage = "fatal: could not read Username for 'https://github.com'"
            return yield* Effect.flip(start(sandboxes))
          }),
        { github: { ...signedIn, token: Effect.suspend(() => Effect.as(takeBack, machineLogin)) } },
      )
      expect(unsealed(fake.commands)).toEqual([])
      expect(result._tag).toBe("BoatGitHubNotConnectedError")
    })
  })

  it("sends this machine's login once the user allows it, readable by the sandbox alone", async () => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      fake.answerScript("openssl genrsa", publicKey)
      const { cloud } = await runSandboxes(
        boatEnv(fake),
        (sandboxes) => Effect.andThen(configured({ sendGitHubLogin: true }), start(sandboxes)),
        { github: signedIn },
      )
      expect(unsealed(fake.commands)).toEqual([expect.stringContaining(`oauth_token: ${machineLogin}`)])
      const sentAt = fake.commands.findIndex((command) => command.includes("openssl"))
      expect(sentAt).toBeGreaterThan(fake.commands.findIndex((command) => command.includes("rm -rf ~/.hinacode-cloud")))
      const inTheClear = JSON.stringify([
        fake.commands,
        fake.createBodies,
        [...fake.files.values()].map(String),
        cloud.forwarded,
      ])
      expect(inTheClear).not.toContain(machineLogin)
      expect(inTheClear).not.toContain(Buffer.from(machineLogin).toString("base64").slice(0, 16))
    })
  })

  it("does not send the login when the setting is turned off while the sandbox makes its key", async () => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { result } = await runSandboxes(
        boatEnv(fake),
        (sandboxes, stub) =>
          Effect.gen(function* () {
            const settings = yield* Settings.Settings
            yield* settings.set({ sandboxes: { sendGitHubLogin: true } })
            fake.answerScript("openssl genrsa", () => {
              Effect.runSync(settings.set({ sandboxes: { sendGitHubLogin: false } }))
              return publicKey
            })
            stub.failing = "projects.clone"
            stub.failureMessage = "fatal: could not read Username for 'https://github.com'"
            return yield* Effect.flip(start(sandboxes))
          }),
        { github: signedIn },
      )
      expect(fake.commands.some((command) => command.includes("openssl genrsa"))).toBe(true)
      expect(unsealed(fake.commands)).toEqual([])
      expect(result._tag).toBe("BoatGitHubNotConnectedError")
      expect(fake.sandboxIds()).toEqual([])
    })
  })

  it.each([
    ["No env", { noEnv: true }],
    ["an environment", { noEnv: false }],
  ])("lets a setup script sign in to GitHub before the clone, with %s", async (_, fields) => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      let polls = 0
      let isEarly = false
      fake.answerSetupStatus(() => {
        polls += 1
        if (polls > 6) return "done"
        isEarly ||= installScript(fake.commands) !== ""
        return "running"
      })
      const { cloud } = await runSandboxes(
        boatEnv(fake),
        (sandboxes) =>
          sandboxes.forThread(threadInput({ create: { ...create, ...fields, setupScript: "./sign-in.sh" } })),
        { github: signedIn },
      )
      expect(cloud.forwarded.map(({ method }) => method)).toContain("projects.clone")
      expect(polls).toBeGreaterThan(6)
      expect(isEarly).toBe(false)
    })
  })

  it("deletes the sandbox and names the fix when its setup script brought no usable login", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      fake.answerSetupStatus(() => "failed")
      const { result } = await runSandboxes(
        boatEnv(fake),
        (sandboxes, stub) => {
          stub.failing = "projects.clone"
          stub.failureMessage = "fatal: could not read Username for 'https://github.com'"
          return Effect.flip(
            sandboxes.forThread(threadInput({ create: { ...create, noEnv: true, setupScript: "./sign-in.sh" } })),
          )
        },
        { github: signedIn },
      )
      expect(result._tag).toBe("BoatNoEnvError")
      expect(fake.createBodies).toHaveLength(1)
      expect(fake.sandboxIds()).toEqual([])
    })
  })

  it.each([
    ["keeps the GitHub login its setup script made", 0, 0],
    ["gets this machine's login when its setup script made none", 1, 1],
  ])("%s", async (_, ownLogin, sent) => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      fake.answerSetupStatus(() => "done")
      fake.answerScript("openssl genrsa", publicKey)
      fake.answerScript("gh auth token", "", ownLogin)
      await runSandboxes(
        boatEnv(fake),
        (sandboxes) =>
          Effect.andThen(
            configured({ sendGitHubLogin: true }),
            sandboxes.forThread(threadInput({ create: { ...create, setupScript: "./sign-in.sh" } })),
          ),
        { github: signedIn },
      )
      expect(unsealed(fake.commands)).toHaveLength(sent)
    })
  })

  it("sends the login again to its own sandbox after a stop", async () => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      fake.answerScript("openssl genrsa", publicKey)
      fake.answerScript("readlink", "")
      await runSandboxes(
        boatEnv(fake),
        (sandboxes) =>
          Effect.gen(function* () {
            yield* configured({ sendGitHubLogin: true })
            yield* start(sandboxes)
            fake.seedSandbox(fake.sandboxIds()[0]!, "archived", { hinacode: "thread" })
            yield* sandboxes.reconnect(CLOUD_ID)
          }),
        { github: signedIn },
      )
      expect(unsealed(fake.commands)).toHaveLength(2)
    })
  })

  it("uses boat's GitHub connection rather than this machine's login", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      await runSandboxes(
        boatEnv(fake),
        (sandboxes) => Effect.andThen(configured({ sendGitHubLogin: true }), start(sandboxes)),
        { github: signedIn },
      )
      expect(fake.commands.some((command) => command.includes("openssl"))).toBe(false)
    })
  })

  it("asks for gh auth login when the login it may send is missing", async () => {
    await withFake(async (fake) => {
      fake.disconnectGitHub()
      const { result } = await runSandboxes(
        boatEnv(fake),
        (sandboxes) => Effect.andThen(configured({ sendGitHubLogin: true }), Effect.flip(start(sandboxes))),
        { github: { ...signedIn, auth: Effect.succeed({ type: "signedOut" }) } },
      )
      expect(result._tag).toBe("GitHubLoginMissingError")
      expect(result.message).toContain("gh auth login")
      expect(fake.createBodies).toEqual([])
    })
  })

  it.each([
    "git clone failed: fatal: could not read Username for 'https://github.com': terminal prompts disabled",
    "gh repo clone failed: GraphQL: Could not resolve to a Repository with the name 'acme/app'. (repository)",
    "gh repo clone failed: HTTP 401: Bad credentials (https://api.github.com/graphql)",
  ])("names what to change instead of the raw output when the sandbox may not read the repository", async (output) => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { result } = await runSandboxes(boatEnv(fake), (sandboxes, stub) => {
        stub.failing = "projects.clone"
        stub.failureMessage = output
        return Effect.flip(start(sandboxes))
      })
      expect(result._tag).toBe("BoatRepositoryUnreadableError")
      expect(result.message).toContain("https://boat.dev/dashboard?tab=environment")
      expect(result.message).toContain("acme/app")
      expect(result.message).toContain("GH_TOKEN")
      expect(result.message).not.toContain("failed:")
      expect(fake.sandboxIds()).toEqual([])
    })
  })
})

describe("Sandboxes on InstaBox", () => {
  it("asks for a GH_TOKEN when the machine may not read the repository", async () => {
    await withFakeInstabox(async (fake) => {
      const { result } = await runSandboxes(instaboxEnv(fake), (sandboxes, stub) => {
        stub.failing = "projects.clone"
        stub.failureMessage = "fatal: could not read Username for 'https://github.com'"
        return Effect.flip(sandboxes.forThread(threadInput({ create: instaboxCreate })))
      })
      expect(result._tag).toBe("InstaboxRepositoryUnreadableError")
      expect(result.message).toContain("GH_TOKEN")
    })
  })

  it("creates a machine, pairs through its published port and lists it with its environment", async () => {
    await withFakeInstabox(async (fake) => {
      fake.setOperationPolls(2)
      const { result, added } = await runSandboxes(instaboxEnv(fake), (sandboxes) =>
        Effect.all([sandboxes.connect({ create: instaboxCreate }), sandboxes.list]),
      )
      const [environment, accounts] = result
      const id = fake.lastCreatedId()!
      expect(fake.createBodies).toEqual([
        expect.objectContaining({
          name: "build-box",
          templateId: "agent-browser",
          metadata: { hinacode: "machine" },
          secrets: "all",
        }),
      ])
      const script = installScript(fake.commands)
      expect(script).toContain("hinacode serve --port 48081")
      expect(script).not.toContain("--host")
      expect(fake.ports).toMatchObject([{ machineId: id, port: 48081 }])
      const relay = `48081-${id.slice(2)}.instabox.test`
      expect(parsePairingUrl(added[0]!.pairingUrl)).toMatchObject({
        hosts: [relay],
        port: 443,
        relay,
        key: INSTABOX_HOST_KEY,
      })
      expect(accounts.find((account) => account.provider === "instabox")).toEqual({
        provider: "instabox",
        status: "ready",
        sandboxes: [
          {
            provider: "instabox",
            id,
            name: "build-box",
            state: "running",
            cpus: 4,
            memoryMiB: 8192,
            use: "machine",
            environmentId: environment.id,
            kept: null,
          },
        ],
      })
    })
  })

  it("deletes a machine with the confirm header and removes its environment", async () => {
    await withFakeInstabox(async (fake) => {
      const { result, cloud } = await runSandboxes(instaboxEnv(fake), (sandboxes) =>
        Effect.gen(function* () {
          yield* sandboxes.connect({ create: instaboxCreate })
          yield* sandboxes.act({ provider: "instabox", id: fake.lastCreatedId()! }, "delete")
          return yield* sandboxes.list
        }),
      )
      const id = fake.lastCreatedId()!
      expect(fake.deleteConfirmHeaders).toEqual([id])
      expect(fake.deleted).toEqual([id])
      expect(cloud.removed).toEqual([CLOUD_ID])
      expect(result.find((account) => account.provider === "instabox")).toMatchObject({ sandboxes: [] })
    })
  })

  it("deletes the new machine and adds no environment when the install fails", async () => {
    await withFakeInstabox(async (fake) => {
      fake.setExecOutput({ stdout: "", stderr: "npm ERR! network", exitCode: 1 })
      const { result, added } = await runSandboxes(instaboxEnv(fake), (sandboxes) =>
        Effect.flip(sandboxes.connect({ create: instaboxCreate })),
      )
      expect(result._tag).toBe("SandboxMachineError")
      expect(fake.deleted).toEqual([fake.lastCreatedId()])
      expect(fake.machineIds()).toEqual([])
      expect(added).toEqual([])
    })
  })

  it("reports InstaBox as not configured without a key while boat still lists", async () => {
    await withFake(async (boat) => {
      boat.seedSandbox("sb-live", "ready")
      const { result } = await runSandboxes(boatEnv(boat), (sandboxes) => sandboxes.list)
      expect(result).toEqual([
        expect.objectContaining({
          provider: "boat",
          status: "ready",
          sandboxes: [expect.objectContaining({ id: "sb-live" })],
        }),
        { provider: "instabox", status: "notConfigured" },
      ])
    })
  })
})

describe("Sandboxes and the relay", () => {
  it("links a new sandbox to the relay when the user is signed in", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { added, cloud } = await runSandboxes(boatEnv(fake), (sandboxes) => sandboxes.connect({ create }), {
        relayAccount: signedInStatus("https://relay.example.com"),
        relayStatus: { state: "linking", url: "https://relay.example.com/link?code=CODE-1", userCode: "CODE-1" },
        onApproveLink: (_, stub) => {
          stub.relayStatus = { state: "connecting", hostname: "abc123.hinacode.app", error: null }
        },
      })
      const script = fake.commands.find((command) => command.includes("hinacode pair")) ?? ""
      expect(script).toContain("hinacode serve --host 127.0.0.1 --port 48081 --relay")
      expect(script).toContain('Environment="HINACODE_RELAY_URL=https://relay.example.com"')
      expect(script).toContain('Environment="HINACODE_MACHINE_NAME=created"')
      expect(cloud.approvedLinks).toEqual(["CODE-1"])
      expect(added).toHaveLength(1)
    })
  })

  it("does not re-approve an existing sandbox that is already linked to the relay", async () => {
    await withFake(async (fake) => {
      fake.seedSandbox("sb-linked", "ready")
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { cloud } = await runSandboxes(
        boatEnv(fake),
        (sandboxes) => sandboxes.connect({ sandbox: { provider: "boat", id: "sb-linked" } }),
        {
          relayAccount: signedInStatus(),
          relayStatus: { state: "connected", hostname: "abc123.hinacode.app" },
        },
      )
      expect(cloud.approvedLinks).toEqual([])
      expect(cloud.forwarded.some((call) => call.method === "remote.status")).toBe(true)
    })
  })

  it("keeps the paired sandbox when relay approval is refused", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const { result, added, cloud } = await runSandboxes(boatEnv(fake), (sandboxes) => sandboxes.connect({ create }), {
        relayAccount: signedInStatus(),
        relayStatus: { state: "linking", url: "https://relay.hinacode.app/link?code=LIMIT", userCode: "LIMIT" },
        approveResult: false,
      })
      expect(result).toMatchObject({ id: CLOUD_ID, name: "created" })
      expect(cloud.approvedLinks).toEqual(["LIMIT"])
      expect(added).toHaveLength(1)
      expect(fake.sandboxIds()).toEqual(["sb-created-1"])
    })
  })

  it("does not approve a relay link when thread sandbox setup fails", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const failed = await runSandboxes(
        boatEnv(fake),
        (sandboxes, stub) => {
          stub.failing = "projects.clone"
          return Effect.flip(sandboxes.forThread(threadInput()))
        },
        {
          relayAccount: signedInStatus(),
          relayStatus: { state: "linking", url: "https://relay.hinacode.app/link?code=NOPE", userCode: "NOPE" },
        },
      )
      expect(failed.result._tag).toBe("SandboxMachineError")
      expect(failed.cloud.approvedLinks).toEqual([])
      expect(fake.sandboxIds()).toEqual([])
    })
  })

  it("links a thread sandbox to the relay once clone and draft succeed", async () => {
    await withFake(async (fake) => {
      fake.setMachineOutput({ stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 })
      const succeeded = await runSandboxes(boatEnv(fake), (sandboxes) => sandboxes.forThread(threadInput()), {
        relayAccount: signedInStatus(),
        relayStatus: { state: "linking", url: "https://relay.hinacode.app/link?code=OK-1", userCode: "OK-1" },
        onApproveLink: (_, stub) => {
          stub.relayStatus = { state: "connecting", hostname: "thread1.hinacode.app", error: null }
        },
      })
      expect(succeeded.result).toMatchObject({ id: "draft-2" })
      expect(succeeded.cloud.approvedLinks).toEqual(["OK-1"])
    })
  })
})
