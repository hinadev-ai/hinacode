import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer, Option } from "effect"
import { describe, expect, it } from "@effect/vitest"
import type { Attachment, Project, SandboxSettings, Thread } from "../../../shared/domain.ts"
import { Attachments } from "../Attachments.ts"
import { Git } from "../Git.ts"
import { Projects } from "../Projects.ts"
import { Secrets, threadSecretPrefix } from "../Secrets.ts"
import * as Settings from "../Settings.ts"
import { Threads } from "../Threads.ts"
import { Worktrees } from "../Worktrees.ts"
import { LOW_MEMORY_BYTES, make, Placement } from "./Placement.ts"
import { type CloudDraftStart, SandboxMachineError, Sandboxes } from "./Sandboxes.ts"

const GIB = 1024 ** 3
const LOW = LOW_MEMORY_BYTES - 1
const HERE = { on: "here", lowMemory: null }
const CLOUD = { on: "cloud" }

const projects = [
  { id: "app", kind: "folder", rootPath: "/here/app", repository: "acme/app" },
  { id: "notes", kind: "folder", rootPath: "/here/notes" },
  { id: "bot", kind: "bot", rootPath: "/here/bot", repository: "acme/app" },
  { id: "bot-cloud", kind: "bot", rootPath: "/here/bot-cloud", placement: "cloud" },
  { id: "bot-local", kind: "bot", rootPath: "/here/bot-local", placement: "local" },
  { id: "bot-default", kind: "bot", rootPath: "/here/bot-default", placement: null },
] as unknown as ReadonlyArray<Project & { repository?: string }>

const draft = {
  id: "draft-1",
  projectId: "app",
  status: "draft",
  provider: "codex",
  model: "gpt-6.3-astra",
  effort: "high",
  fastMode: false,
  accessMode: "full",
} as Thread

const image: Attachment = {
  id: "a",
  name: "a.png",
  path: "/here/a.png",
  mime: "image/png",
  kind: "image",
  bytes: 3,
}

interface World {
  available: number
  draft: Thread
  boatFails: boolean
  readonly pushed: Set<string>
  commitsAhead: number
  secret: string | null
  readonly drafts: Array<CloudDraftStart>
  readonly cleared: Array<string>
}

const withPlacement = <A, E>(
  sandboxes: Partial<SandboxSettings>,
  use: (placement: typeof Placement.Service, world: World) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const world: World = {
      available: 20 * GIB,
      draft,
      boatFails: false,
      pushed: new Set(["feat/login"]),
      commitsAhead: 0,
      secret: null,
      drafts: [],
      cleared: [],
    }
    const memory = Effect.sync(() => world.available)
    const layer = Layer.effect(Placement, make(memory)).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(Projects, {
            listWithRepositories: Effect.succeed(projects),
            get: (id) =>
              Effect.succeed((projects.find((project) => project.id === id) ?? { rootPath: "/here/app" }) as Project),
          }),
          Layer.mock(Git, {
            run: () => Effect.sync(() => `${world.commitsAhead}\n`),
            remote: (_cwd, args) =>
              Effect.sync(() => {
                const ref = args.at(-1)!
                return world.pushed.has(ref.replace("refs/heads/", "")) ? `${"a".repeat(40)}\t${ref}\n` : ""
              }),
          }),
          Layer.mock(Secrets, {
            backend: "none",
            namesUnder: () => Effect.succeed(["API_KEY"]),
            get: (name) => Effect.sync(() => Option.some(world.secret ?? `value of ${name}`)),
            clearUnder: (prefix) => Effect.sync(() => void world.cleared.push(prefix)),
          }),
          Layer.mock(Threads, { get: () => Effect.sync(() => world.draft), whilePlacing: (_, effect) => effect }),
          Layer.mock(Attachments, {
            folderOf: () => "",
            read: () => Effect.succeed({ dataUrl: "data:image/png;base64,AAAA" }),
          }),
          Layer.mock(Worktrees, { currentBranch: () => Effect.succeed("feat/login") }),
          Layer.mock(Sandboxes, {
            draftThread: (input) =>
              Effect.suspend(() => {
                world.drafts.push(input)
                return world.boatFails
                  ? Effect.fail(new SandboxMachineError({ message: "boat is down" }))
                  : Effect.succeed({
                      thread: { ...draft, id: "cloud-1" },
                      attachments: [{ ...image, path: "/there/a.png" }],
                    })
              }),
          }),
        ),
      ),
      Layer.provideMerge(Settings.layer(mkdtempSync(join(tmpdir(), "hinacode-placement-")))),
      Layer.provide(NodeServices.layer),
    )
    return yield* Effect.gen(function* () {
      yield* Settings.Settings.use((settings) => settings.set({ sandboxes }))
      return yield* use(yield* Placement, world)
    }).pipe(Effect.provide(layer))
  })

describe("where a new thread runs", () => {
  it.effect("is this machine by default, however little memory is free", () =>
    withPlacement({}, (placement, world) =>
      Effect.gen(function* () {
        world.available = 0
        expect(yield* placement.decide("app")).toEqual(HERE)
      }),
    ),
  )

  it.effect("is the cloud for every thread when the user chose that", () =>
    withPlacement({ placement: "cloud" }, (placement) =>
      Effect.gen(function* () {
        expect(yield* placement.decide("app")).toEqual(CLOUD)
      }),
    ),
  )

  it.effect("is the cloud in automatic only while memory is short", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        world.available = LOW_MEMORY_BYTES
        expect(yield* placement.decide("app")).toEqual(HERE)
        expect(yield* placement.decide("notes")).toEqual(HERE)
        world.available = LOW
        expect(yield* placement.decide("app")).toEqual(CLOUD)
      }),
    ),
  )

  it.effect("is this machine with a warning for a thread that cannot move while memory is short", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        world.available = LOW
        expect(yield* placement.decide("notes")).toEqual({
          on: "here",
          lowMemory: { availableBytes: LOW, shortage: 1 },
        })
        expect(yield* placement.decide("bot")).toEqual({ on: "here", lowMemory: { availableBytes: LOW, shortage: 1 } })
      }),
    ),
  )

  it.effect("stays this machine for a project without a GitHub origin, and for a bot", () =>
    withPlacement({ placement: "cloud" }, (placement) =>
      Effect.gen(function* () {
        expect(yield* placement.decide("notes")).toEqual(HERE)
        expect(yield* placement.decide("bot")).toEqual(HERE)
      }),
    ),
  )

  it.effect("is what the caller asked for", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        expect(yield* placement.decide("app", "cloud")).toEqual(CLOUD)
        world.available = 0
        expect(yield* placement.decide("app", "here")).toEqual(HERE)
      }),
    ),
  )

  it.effect("honors the owning project's placement override before global settings", () =>
    withPlacement({ placement: "local" }, (placement, world) =>
      Effect.gen(function* () {
        expect(yield* placement.decide("app", undefined, "bot-cloud")).toEqual(CLOUD)
        expect(yield* placement.decide("app", undefined, "bot-default")).toEqual(HERE)
        expect(yield* placement.decide("notes", undefined, "bot-cloud")).toEqual(HERE)
        world.available = 3 * GIB
        expect(yield* placement.lowMemoryAtSend({ ...draft, ownerProjectId: "bot-cloud" })).toEqual({
          availableBytes: 3 * GIB,
          shortage: 1,
        })
        expect(yield* placement.lowMemoryHere("bot-cloud")).toEqual({ availableBytes: 3 * GIB, shortage: 1 })
        expect(yield* placement.lowMemoryAtSend({ ...draft, ownerProjectId: "bot-local" })).toBeNull()
        expect(yield* placement.lowMemoryHere("bot-local")).toBeNull()
      }),
    ),
  )

  it.effect("allows a local-only project to override global cloud placement", () =>
    withPlacement({ placement: "cloud" }, (placement, world) =>
      Effect.gen(function* () {
        expect(yield* placement.decide("app", undefined, "bot-local")).toEqual(HERE)
        world.available = 0
        expect(yield* placement.lowMemoryAtSend({ ...draft, ownerProjectId: "bot-local" })).toBeNull()
      }),
    ),
  )
})

describe("a draft that is about to start", () => {
  const place = (placement: typeof Placement.Service) => placement.place({ threadId: draft.id, attachments: [image] })

  it.effect("moves to a sandbox with its agent, its files and the branch that is checked out here", () =>
    withPlacement({ placement: "cloud" }, (placement, world) =>
      Effect.gen(function* () {
        expect(yield* place(placement)).toMatchObject({
          thread: { id: "cloud-1" },
          attachments: [{ path: "/there/a.png" }],
          workspace: { mode: "local", target: { _tag: "branch", ref: "feat/login" } },
        })
        expect(world.drafts).toMatchObject([
          {
            projectId: "app",
            branch: "feat/login",
            options: { provider: "codex", model: "gpt-6.3-astra", effort: "high" },
            secrets: [{ name: "API_KEY", value: `value of ${threadSecretPrefix(draft.id)}API_KEY` }],
          },
        ])
        expect(world.cleared).toEqual([threadSecretPrefix(draft.id)])
      }),
    ),
  )

  it.effect("is refused before a sandbox starts when its branch is not on GitHub", () =>
    withPlacement({ placement: "cloud" }, (placement, world) =>
      Effect.gen(function* () {
        world.pushed.clear()
        expect((yield* Effect.flip(place(placement))).message).toContain('"feat/login" is not a branch on GitHub')
        expect(world.drafts).toEqual([])
      }),
    ),
  )

  it.effect("is refused before a sandbox starts when its branch has commits that GitHub lacks", () =>
    withPlacement({ placement: "cloud" }, (placement, world) =>
      Effect.gen(function* () {
        world.commitsAhead = 2
        expect((yield* Effect.flip(place(placement))).message).toContain("commits that are not on GitHub")
        expect(world.drafts).toEqual([])
        const target = { _tag: "branch" as const, ref: "origin/feat/login" }
        yield* placement.place({ threadId: draft.id, attachments: [], workspace: { mode: "worktree", target } })
        expect(world.drafts).toHaveLength(1)
      }),
    ),
  )

  it.effect("is refused before a sandbox starts when it holds a 1Password reference, which stays here", () =>
    withPlacement({ placement: "cloud" }, (placement, world) =>
      Effect.gen(function* () {
        world.secret = "op://vault/item/field"
        expect((yield* Effect.flip(place(placement))).message).toContain('"API_KEY" is a 1Password reference')
        expect(world.drafts).toEqual([])
        expect(world.cleared).toEqual([])
      }),
    ),
  )

  it.effect("forks a worktree or a race from the branch on GitHub, which is the only one a fresh clone has", () =>
    withPlacement({ placement: "cloud" }, (placement, world) =>
      Effect.gen(function* () {
        const start = { threadId: draft.id, attachments: [] }
        const target = { _tag: "branch" as const, ref: "feat/login" }
        const onOrigin = { _tag: "branch", ref: "origin/feat/login" }
        const worktree = yield* placement.place({ ...start, workspace: { mode: "worktree", target } })
        expect(worktree.workspace).toEqual({ mode: "worktree", target: onOrigin })
        expect(world.drafts.at(-1)?.branch).toBeNull()
        const race = yield* placement.place({ ...start, count: 2, workspace: { mode: "local", target } })
        expect(race.workspace?.target).toEqual(onOrigin)
        world.pushed.clear()
        expect((yield* placement.place({ ...start, count: 2 })).workspace).toBeUndefined()
      }),
    ),
  )

  it.effect("stays when there is memory, and warns only if it is short when the draft starts", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        expect((yield* place(placement)).thread.id).toBe(draft.id)
        expect(yield* placement.lowMemoryAtSend(draft)).toBeNull()
        world.available = LOW
        expect(yield* placement.lowMemoryAtSend(draft)).toEqual({ availableBytes: LOW, shortage: 1 })
      }),
    ),
  )

  it.effect("goes where the user sends this one, whatever the setting says", () =>
    withPlacement({ placement: "cloud" }, (placement, world) =>
      Effect.gen(function* () {
        world.available = 0
        const start = { threadId: draft.id, attachments: [] }
        expect((yield* placement.place({ ...start, runOn: "here" })).thread.id).toBe(draft.id)
        expect(yield* placement.lowMemoryAtSend(draft)).toBeNull()
        expect((yield* placement.place({ ...start, runOn: "cloud" })).thread.id).toBe("cloud-1")
      }),
    ),
  )

  it.effect("fails when boat fails, instead of starting here", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        world.available = 0
        world.boatFails = true
        expect((yield* Effect.flip(place(placement))).message).toBe("boat is down")
        expect(world.cleared).toEqual([])
      }),
    ),
  )

  it.effect("starts here with a warning when a client that cannot move it sends it while memory is short", () =>
    Effect.forEach(["auto", "cloud"] as const, (setting) =>
      withPlacement({ placement: setting }, (placement, world) =>
        Effect.gen(function* () {
          world.available = LOW_MEMORY_BYTES
          expect(yield* placement.lowMemoryAtSend(draft)).toBeNull()
          expect(yield* placement.lowMemoryHere()).toBeNull()
          world.available = LOW
          expect(yield* placement.lowMemoryAtSend(draft)).toEqual({ availableBytes: LOW, shortage: 1 })
          expect(yield* placement.lowMemoryHere()).toEqual({ availableBytes: LOW, shortage: 1 })
        }),
      ),
    ),
  )

  it.effect("counts a new shortage only after memory was enough again", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        const shortages: Array<number | undefined> = []
        for (const available of [LOW, 0, 20 * GIB, LOW, LOW]) {
          world.available = available
          shortages.push((yield* placement.lowMemoryHere())?.shortage)
        }
        expect(shortages).toEqual([1, 1, undefined, 2, 2])
      }),
    ),
  )

  it.effect("keeps the user's choice of this machine until the draft is placed another way", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        world.available = LOW
        world.draft = { ...draft, projectId: "notes" }
        yield* placement.place({ threadId: draft.id, attachments: [], runOn: "here" })
        expect(yield* placement.lowMemoryAtSend(draft)).toBeNull()
        expect(yield* placement.lowMemoryAtSend(draft)).toBeNull()
        yield* place(placement)
        expect(yield* placement.lowMemoryAtSend(draft)).toEqual({ availableBytes: LOW, shortage: 1 })
      }),
    ),
  )
})
