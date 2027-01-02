import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, ManagedRuntime, Schema, Stream } from "effect"
import { vi } from "vitest"
import { unlistedModel } from "../../shared/agent.ts"
import { type Message, ThreadExport } from "../../shared/domain.ts"
import { AntigravityProvider } from "../agents/antigravity/index.ts"
import { ClaudeProvider } from "../agents/claude/index.ts"
import { CodexProvider } from "../agents/codex/index.ts"
import { GrokProvider } from "../agents/grok/index.ts"
import { MagpieProvider } from "../agents/magpie/index.ts"
import { MuseProvider } from "../agents/muse/index.ts"
import { OpencodeProvider } from "../agents/opencode/index.ts"
import { PiProvider } from "../agents/pi/index.ts"
import type { AgentProvider } from "../agents/provider.ts"
import { SakanaProvider } from "../agents/sakana/index.ts"
import { makeTestAppLayer } from "../testing.ts"
import { AgentRunner } from "./AgentRunner.ts"
import { Artifacts } from "./Artifacts.ts"
import { Attachments } from "./Attachments.ts"
import { PersistenceError } from "./errors.ts"
import { makeEventsLayer } from "./Events.ts"
import { Messages } from "./Messages.ts"
import { Projects } from "./Projects.ts"
import { PullRequests } from "./PullRequests.ts"
import { folderScript } from "./sandboxes/folderScript.ts"
import { Scratch } from "./Scratch.ts"
import { Settings } from "./Settings.ts"
import { Threads } from "./Threads.ts"
import { type MovedThread, ThreadTransfer, ThreadTransferError } from "./ThreadTransfer.ts"
import { Worktrees } from "./Worktrees.ts"

vi.mock("electron", () => ({
  Notification: EventTarget,
  app: { getPath: () => "", focus: () => {} },
  ipcMain: { handle: () => {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: { showItemInFolder: () => undefined },
  safeStorage: { isEncryptionAvailable: () => false },
}))

const overTheWire = Schema.fromJsonString(ThreadExport)

const turnFolders: Array<string> = []

const provider = (id: AgentProvider["id"]): AgentProvider => ({
  id,
  listModels: Effect.succeed([unlistedModel(`${id}-model`, id)]),
  account: () => Effect.succeed({ type: "signedOut" }),
  planLimits: () => Effect.succeed(null),
  usage: () => Effect.succeed(null),
  listCommands: () => Effect.succeed([]),
  runTurn: ({ cwd }) => {
    turnFolders.push(cwd)
    return Stream.empty
  },
  steer: () => Effect.succeed(true),
  interrupt: () => Effect.void,
  respondApproval: () => Effect.succeed(false),
  respondQuestion: () => Effect.succeed(true),
  setAccessMode: () => Effect.void,
})

const providers = Layer.mergeAll(
  Layer.succeed(ClaudeProvider, provider("claude")),
  Layer.succeed(CodexProvider, provider("codex")),
  Layer.succeed(MuseProvider, provider("muse")),
  Layer.succeed(OpencodeProvider, provider("opencode")),
  Layer.succeed(MagpieProvider, provider("magpie")),
  Layer.succeed(PiProvider, provider("pi")),
  Layer.succeed(AntigravityProvider, provider("antigravity")),
  Layer.succeed(SakanaProvider, provider("sakana")),
  Layer.succeed(GrokProvider, provider("grok")),
)

const PULL_REQUEST = "https://github.com/acme/app/pull/7"
const PIXEL = Buffer.from("89504e470d0a1a0a", "hex")

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" }).trim()

const makeApp = (dir: string) => {
  mkdirSync(dir, { recursive: true })
  return ManagedRuntime.make(
    makeTestAppLayer(join(dir, "hinacode.sqlite"), { providers, events: makeEventsLayer(() => {}) }),
  )
}

const text = (threadId: string, id: string, role: Message["role"], content: string): Message => ({
  id,
  threadId,
  role,
  parts: [{ type: "text", text: content }],
  createdAt: `2026-12-22T00:00:0${role === "user" ? 1 : 2}.000Z`,
  completedAt: null,
  usage: null,
  forkPoint: null,
})

describe("a thread that moves from a sandbox to this machine", () => {
  let dir = ""
  let sandbox: ReturnType<typeof makeApp>
  let here: ReturnType<typeof makeApp>
  let localProject = ""
  let threadId = ""
  let head = ""
  let artifactId = ""
  let moved: MovedThread
  let oldId = ""
  let oldArtifactId = ""
  let unmentionedId = ""
  let draftArtifactId = ""
  let kept: ReadonlyArray<string> = []
  let old: MovedThread
  let sideId = ""
  let side: MovedThread

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "hinacode-transfer-"))
    const origin = join(dir, "origin.git")
    const seed = join(dir, "seed")
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin])
    execFileSync("git", ["init", "-q", "-b", "main", seed])
    git(seed, "commit", "-q", "--allow-empty", "-m", "init")
    git(seed, "push", "-q", origin, "main")
    for (const clone of ["sandbox-repo", "local-repo"]) execFileSync("git", ["clone", "-q", origin, join(dir, clone)])
    sandbox = makeApp(join(dir, "sandbox"))
    here = makeApp(join(dir, "here"))
    localProject = await here
      .runPromise(
        Projects.use((projects) =>
          projects.create({ name: "app", rootPath: join(dir, "local-repo"), setupScript: null }),
        ),
      )
      .then(({ id }) => id)

    await sandbox.runPromise(
      Effect.gen(function* () {
        const threads = yield* Threads
        const project = yield* Projects.use((projects) =>
          projects.create({ name: "app", rootPath: join(dir, "sandbox-repo"), setupScript: null }),
        )
        const thread = yield* threads.create({
          projectId: project.id,
          title: "Fix login",
          provider: "claude",
          model: "claude-model",
          worktree: { branch: "fix/login", baseRef: "main" },
        })
        const worktree = yield* Worktrees.use((worktrees) => worktrees.get(thread.worktreeId!))
        writeFileSync(join(worktree.path, "login.ts"), "fixed\n")
        git(worktree.path, "add", ".")
        git(worktree.path, "commit", "-q", "-m", "fix login")
        git(worktree.path, "push", "-q", "origin", "fix/login")
        head = git(worktree.path, "rev-parse", "HEAD")

        threadId = thread.id
        const staged = yield* Attachments.use((attachments) =>
          attachments.stage(threadId, {
            name: "it's broken.png",
            dataUrl: `data:image/png;base64,${PIXEL.toString("base64")}`,
          }),
        )
        const scratch = yield* Scratch.use((folders) => folders.ensure(thread))
        writeFileSync(join(scratch, "after.png"), PIXEL)
        writeFileSync(join(scratch, "build.log"), "noise")
        mkdirSync(join(scratch, "secrets"), { recursive: true })
        writeFileSync(join(scratch, "secrets", "token.png"), "hush")
        artifactId = (yield* Artifacts.use((artifacts) => artifacts.createDocument({ threadId, title: "Plan" }))).id
        const messages = yield* Messages
        yield* messages.insert(text(threadId, "m1", "user", `See ${staged.path}`))
        yield* messages.insert(text(threadId, "m2", "assistant", `Fixed. ![after](${join(scratch, "after.png")})`))
        yield* PullRequests.use((links) => links.link(threadId, PULL_REQUEST))
        const side = yield* threads.sidechat(threadId)
        sideId = side.id
        const sideScratch = yield* Scratch.use((folders) => folders.ensure(side))
        writeFileSync(join(sideScratch, "trace.png"), PIXEL)
        yield* messages.insert(
          text(
            sideId,
            "s1",
            "assistant",
            `![a](${join(sideScratch, "trace.png")}) ![b](${join(scratch, "after.png")})`,
          ),
        )
        yield* threads.settle(threadId)

        const reset = yield* threads.create({
          projectId: project.id,
          title: "Reset, then deleted",
          provider: "claude",
          model: "claude-model",
        })
        const shown = yield* Attachments.use((attachments) =>
          attachments.stage(reset.id, {
            name: "before.png",
            dataUrl: `data:image/png;base64,${PIXEL.toString("base64")}`,
          }),
        )
        oldArtifactId = (yield* Artifacts.use((artifacts) =>
          artifacts.createDocument({ threadId: reset.id, title: "Old plan" }),
        )).id
        unmentionedId = (yield* Artifacts.use((artifacts) =>
          artifacts.createDocument({ threadId: reset.id, title: "Made in the panel" }),
        )).id
        const draft = yield* threads.create({
          projectId: project.id,
          title: "Draft",
          provider: "claude",
          model: "claude-model",
        })
        yield* threads.update({ id: draft.id, status: "draft" })
        draftArtifactId = (yield* Artifacts.use((artifacts) =>
          artifacts.createDocument({ threadId: draft.id, title: "Drafted" }),
        )).id
        yield* messages.insert(text(reset.id, "r1", "user", `See ${shown.path}`))
        yield* messages.insert(text(reset.id, "r2", "assistant", `Published @artifact:${oldArtifactId}`))
        oldId = (yield* threads.reset(reset.id)).archived!.id
        yield* threads.remove(reset.id)
      }),
    )

    const all = await sandbox.runPromise(ThreadTransfer.use((transfer) => transfer.exportAll))
    kept = all
      .filter(({ thread }) => thread.status !== "draft")
      .flatMap(({ folders }) => folders.filter(({ kind }) => kind === "artifact").map(({ path }) => basename(path)))
    const movedOf = (id: string): MovedThread => {
      const exported = all.find(({ thread }) => thread.id === id)!
      return {
        exported: Schema.decodeSync(overTheWire)(Schema.encodeSync(overTheWire)(exported)),
        folders: exported.folders.map((folder) => ({
          folder,
          tar: Buffer.from(execFileSync("bash", ["-c", folderScript(folder)], { encoding: "utf8" }), "base64"),
        })),
      }
    }
    moved = movedOf(threadId)
    side = movedOf(sideId)
    old = movedOf(oldId)
    await sandbox.dispose()
    rmSync(join(dir, "sandbox"), { recursive: true, force: true })
    rmSync(join(dir, "sandbox-repo"), { recursive: true, force: true })
  }, 30_000)

  afterAll(async () => {
    await here.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  const bring = (alongside: Effect.Effect<void, PersistenceError> = Effect.void) =>
    ThreadTransfer.use((transfer) => transfer.import(localProject, [side, moved], alongside))

  it("stores nothing when the step beside it fails", async () => {
    const error = await here.runPromise(
      Effect.flip(bring(Effect.fail(new PersistenceError({ operation: "test", cause: "no" })))),
    )
    expect(error._tag).toBe("ThreadTransferError")
    expect(await here.runPromise(Threads.use((threads) => threads.list))).toEqual([])
    expect(await here.runPromise(Messages.use((messages) => messages.list(threadId)))).toEqual([])
  })

  it("leaves another thread's files alone when an id resembles it", async () => {
    const { local, folder } = await here.runPromise(
      Effect.gen(function* () {
        const local = yield* Threads.use((threads) =>
          threads.create({ projectId: localProject, title: "Mine", provider: "claude", model: "claude-model" }),
        )
        return { local, folder: yield* Scratch.use((scratch) => scratch.ensure(local)) }
      }),
    )
    writeFileSync(join(folder, "notes.md"), "mine")
    const imposter = {
      ...moved,
      exported: { ...moved.exported, thread: { ...moved.exported.thread, id: `local-${local.id}` } },
    }
    const error = await here.runPromise(
      Effect.flip(ThreadTransfer.use((transfer) => transfer.import(localProject, [imposter], Effect.void))),
    )
    expect(error.message).toContain("unsafe")
    expect(readFileSync(join(folder, "notes.md"), "utf8")).toBe("mine")
  })

  it("puts every message and link on the moved thread, whatever thread they name", async () => {
    const foreign = {
      ...moved,
      exported: {
        ...moved.exported,
        messages: moved.exported.messages.map((message) => ({ ...message, threadId: "someone-else" })),
        pullRequests: moved.exported.pullRequests.map((link) => ({ ...link, threadId: "someone-else" })),
      },
    }
    await here.runPromise(
      Effect.flip(
        ThreadTransfer.use((transfer) =>
          transfer.import(
            localProject,
            [foreign],
            Effect.gen(function* () {
              expect(yield* Effect.orDie(Messages.use((messages) => messages.list(threadId)))).toHaveLength(2)
              expect(yield* Effect.orDie(PullRequests.use((links) => links.list(threadId)))).toHaveLength(1)
              return yield* new ThreadTransferError({ message: "roll back" })
            }) as never,
          ),
        ),
      ),
    )
  })

  it("is not stored when the commit it ended on cannot be fetched", async () => {
    const worktree = { ...moved.exported.worktree!, head: "0".repeat(40) }
    const lost = { ...moved, exported: { ...moved.exported, worktree } }
    const error = await here.runPromise(
      Effect.flip(ThreadTransfer.use((transfer) => transfer.import(localProject, [side, lost], Effect.void))),
    )
    expect(error.message).toContain("Could not fetch")
    expect(await here.runPromise(Effect.exit(Threads.use((threads) => threads.get(threadId))))).toMatchObject({
      _tag: "Failure",
    })
  })

  it("keeps the files and artifacts of a reset conversation whose live thread was deleted", async () => {
    const { messages, artifacts } = await here.runPromise(
      Effect.gen(function* () {
        yield* ThreadTransfer.use((transfer) => transfer.import(localProject, [old], Effect.void))
        const result = {
          messages: yield* Messages.use((messages) => messages.list(oldId)),
          artifacts: (yield* Artifacts.use((store) => store.list)).filter(({ threadId }) => threadId === oldId),
        }
        yield* Artifacts.use((store) => store.remove(oldArtifactId))
        return result
      }),
    )
    const path = (messages[0]!.parts[0] as { text: string }).text.slice("See ".length)
    expect(path.startsWith(join(dir, "here"))).toBe(true)
    expect(readFileSync(path)).toEqual(PIXEL)
    expect(artifacts.map(({ id }) => id)).toEqual([oldArtifactId])
  })

  it("gives artifacts no message mentions to a thread that moves", () => {
    expect(kept.toSorted()).toEqual([artifactId, oldArtifactId, unmentionedId, draftArtifactId].toSorted())
  })

  it("reads the same after the sandbox is gone, with its files, pull request and artifact", async () => {
    await here.runPromise(bring())
    const { thread, messages, links, artifacts } = await here.runPromise(
      Effect.gen(function* () {
        return {
          thread: yield* Threads.use((threads) => threads.get(threadId)),
          messages: yield* Messages.use((messages) => messages.list(threadId)),
          links: yield* PullRequests.use((pullRequests) => pullRequests.list(threadId)),
          artifacts: yield* Artifacts.use((store) => store.list),
        }
      }),
    )
    expect(thread).toMatchObject({ title: "Fix login", projectId: localProject, status: "idle" })
    expect(thread.settledAt).toBe(moved.exported.thread.settledAt)
    expect(links).toMatchObject([{ url: PULL_REQUEST, watch: null }])
    expect(artifacts.map(({ id }) => id)).toContain(artifactId)

    const texts = messages.map(({ parts }) => (parts[0] as { text: string }).text)
    const attachment = texts[0]!.slice("See ".length)
    const image = /\((.*)\)/.exec(texts[1]!)![1]!
    for (const path of [attachment, image]) {
      expect(path.startsWith(join(dir, "here"))).toBe(true)
      expect(readFileSync(path)).toEqual(PIXEL)
    }
    expect(existsSync(join(dirname(image), "build.log"))).toBe(false)
    expect(existsSync(join(dirname(image), "secrets", "token.png"))).toBe(false)
  })

  it("keeps its side chat, which shares its worktree", async () => {
    const { sidechats, messages } = await here.runPromise(
      Effect.gen(function* () {
        return {
          sidechats: yield* Threads.use((threads) => threads.sidechats),
          messages: yield* Messages.use((messages) => messages.list(sideId)),
        }
      }),
    )
    expect(sidechats).toMatchObject([{ id: sideId, sideOf: threadId }])
    const images = [...(messages[0]!.parts[0] as { text: string }).text.matchAll(/\((.*?)\)/g)].map(([, path]) => path!)
    expect(images).toHaveLength(2)
    for (const path of images) {
      expect(path.startsWith(join(dir, "here"))).toBe(true)
      expect(readFileSync(path)).toEqual(PIXEL)
    }
  })

  it("continues on its branch, at the commit it ended on, even after git dropped that commit here", async () => {
    const repo = join(dir, "local-repo")
    rmSync(join(repo, ".git", "FETCH_HEAD"), { force: true })
    git(repo, "gc", "-q", "--prune=now")
    expect(() => git(repo, "cat-file", "-e", head)).toThrow()

    await here.runPromise(AgentRunner.use((runner) => runner.send(threadId, "One more thing", [])))
    await vi.waitFor(() => expect(turnFolders).toHaveLength(1))
    expect(git(turnFolders[0]!, "branch", "--show-current")).toBe("fix/login")
    expect(git(turnFolders[0]!, "rev-parse", "HEAD")).toBe(head)
    await vi.waitFor(async () =>
      expect((await here.runPromise(Threads.use((threads) => threads.get(threadId)))).status).toBe("idle"),
    )
  })

  it("does not check its branch out again for a message it refuses, because it is archived", async () => {
    const { error, worktree } = await here.runPromise(
      Effect.gen(function* () {
        const threads = yield* Threads
        yield* Settings.use((settings) => settings.set({ archive: { removeWorktree: true } }))
        const { worktreeId } = yield* threads.archive(threadId, { discardChanges: true })
        const error = yield* Effect.flip(AgentRunner.use((runner) => runner.send(threadId, "Too late", [])))
        return { error, worktree: yield* Worktrees.use((worktrees) => worktrees.get(worktreeId!)) }
      }),
    )
    expect(error.message).toContain("Cannot send to an archived thread")
    expect(worktree.status).toBe("removed")
  })

  it("refuses a thread that is already here, or an id that is a path", async () => {
    const already = await here.runPromise(Effect.flip(bring()))
    expect(already.message).toContain("already has a thread")
    const unsafe = await here.runPromise(
      Effect.flip(
        ThreadTransfer.use((transfer) =>
          transfer.import(
            localProject,
            [{ exported: { ...moved.exported, thread: { ...moved.exported.thread, id: "../up" } }, folders: [] }],
            Effect.void,
          ),
        ),
      ),
    )
    expect(unsafe.message).toContain("unsafe")
  })
})

it("copies an empty folder as an archive with nothing in it", () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-empty-"))
  try {
    for (const kind of ["attachments", "scratch"] as const)
      expect(execFileSync("bash", ["-c", folderScript({ kind, path: dir })]).length).toBeGreaterThan(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
