import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer, Option } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "@effect/vitest"
import type { Attachment, Project, SandboxSettings, Thread } from "../../../shared/domain.ts"
import { Attachments } from "../Attachments.ts"
import { Git } from "../Git.ts"
import { Projects } from "../Projects.ts"
import { Secrets, threadSecretPrefix } from "../Secrets.ts"
import * as Settings from "../Settings.ts"
import { Threads } from "../Threads.ts"
import { Worktrees } from "../Worktrees.ts"
import { make, Placement } from "./Placement.ts"
import { type CloudDraftStart, SandboxMachineError, Sandboxes } from "./Sandboxes.ts"

const GIB = 1024 ** 3
const TOTAL = 32 * GIB
const ENOUGH = 6.5 * GIB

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
      boatFails: false,
      pushed: new Set(["feat/login"]),
      commitsAhead: 0,
      secret: null,
      drafts: [],
      cleared: [],
    }
    const memory = Effect.sync(() => ({ available: world.available, total: TOTAL }))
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
          Layer.mock(Threads, { get: () => Effect.succeed(draft), whilePlacing: (_, effect) => effect }),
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
        expect(yield* placement.decide("app")).toBe("here")
      }),
    ),
  )

  it.effect("is the cloud for every thread when the user chose that", () =>
    withPlacement({ placement: "cloud" }, (placement) =>
      Effect.gen(function* () {
        expect(yield* placement.decide("app")).toBe("cloud")
      }),
    ),
  )

  it.effect("is the cloud in automatic only while memory is short", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        world.available = ENOUGH
        expect(yield* placement.decide("app")).toBe("here")
        yield* TestClock.adjust("3 minutes")
        world.available = ENOUGH - 1
        expect(yield* placement.decide("app")).toBe("cloud")
      }),
    ),
  )

  it.effect("counts threads that just started and have not taken their memory yet", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        world.available = ENOUGH + 5 * GIB
        const places = yield* Effect.forEach(Array.from({ length: 5 }), () => placement.decide("app"), {
          concurrency: "unbounded",
        })
        expect(places).toEqual(["here", "here", "here", "cloud", "cloud"])
        yield* TestClock.adjust("3 minutes")
        expect(yield* placement.decide("app")).toBe("here")
      }),
    ),
  )

  it.effect("stays this machine for a project without a GitHub origin, and for a bot", () =>
    withPlacement({ placement: "cloud" }, (placement) =>
      Effect.gen(function* () {
        expect(yield* placement.decide("notes")).toBe("here")
        expect(yield* placement.decide("bot")).toBe("here")
      }),
    ),
  )

  it.effect("is what the caller asked for", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        expect(yield* placement.decide("app", "cloud")).toBe("cloud")
        world.available = 0
        expect(yield* placement.decide("app", "here")).toBe("here")
      }),
    ),
  )

  it.effect("honors the owning project's placement override before global settings", () =>
    withPlacement({ placement: "local" }, (placement, world) =>
      Effect.gen(function* () {
        expect(yield* placement.decide("app", undefined, "bot-cloud")).toBe("cloud")
        expect(yield* placement.decide("app", undefined, "bot-default")).toBe("here")
        expect(yield* placement.decide("notes", undefined, "bot-cloud")).toBe("here")
        world.available = 3 * GIB
        expect((yield* Effect.flip(placement.admitDraft({ ...draft, ownerProjectId: "bot-cloud" })))._tag).toBe(
          "ShortOnMemoryError",
        )
        yield* placement.admitDraft({ ...draft, ownerProjectId: "bot-local" })
      }),
    ),
  )

  it.effect("allows a local-only project to override global cloud placement", () =>
    withPlacement({ placement: "cloud" }, (placement, world) =>
      Effect.gen(function* () {
        expect(yield* placement.decide("app", undefined, "bot-local")).toBe("here")
        world.available = 0
        yield* placement.admitDraft({ ...draft, ownerProjectId: "bot-local" })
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

  it.effect("needs the memory of every thread in its race", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        world.available = ENOUGH
        const raced = yield* placement.place({ threadId: draft.id, attachments: [], count: 2 })
        expect(raced.thread.id).toBe("cloud-1")
        yield* placement.admitDraft(draft)
        yield* TestClock.adjust("3 minutes")
        expect((yield* Effect.flip(placement.admitDraft(draft, 2)))._tag).toBe("ShortOnMemoryError")
      }),
    ),
  )

  it.effect("stays when there is memory, and is then let through", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        expect((yield* place(placement)).thread.id).toBe(draft.id)
        world.available = 0
        yield* placement.admitDraft(draft)
      }),
    ),
  )

  it.effect("goes where the user sends this one, whatever the setting says", () =>
    withPlacement({ placement: "cloud" }, (placement, world) =>
      Effect.gen(function* () {
        world.available = 0
        const start = { threadId: draft.id, attachments: [] }
        expect((yield* placement.place({ ...start, runOn: "here" })).thread.id).toBe(draft.id)
        yield* placement.admitDraft(draft)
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

  it.effect("is refused with the numbers when a client starts it here while memory is short", () =>
    withPlacement({ placement: "auto" }, (placement, world) =>
      Effect.gen(function* () {
        world.available = 3 * GIB
        const error = yield* Effect.flip(placement.admitDraft(draft))
        expect(error.message).toContain(
          "3.0 GB of memory free, and HinaCode starts another thread here only with 6.5 GB free",
        )
        yield* placement.admitDraft({ ...draft, status: "idle" })
      }),
    ),
  )

  it.effect("is refused the same way when the user chose the cloud, but not for a project that cannot go there", () =>
    withPlacement({ placement: "cloud" }, (placement, world) =>
      Effect.gen(function* () {
        world.available = 3 * GIB
        expect((yield* Effect.flip(placement.admitDraft(draft)))._tag).toBe("ShortOnMemoryError")
        yield* placement.admitDraft({ ...draft, projectId: "notes" })
      }),
    ),
  )
})
