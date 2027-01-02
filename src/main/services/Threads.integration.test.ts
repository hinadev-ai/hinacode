import { randomUUID } from "node:crypto"
import * as SourceControl from "./SourceControl.ts"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeFileSystem, NodeServices } from "@effect/platform-node"
import { afterAll, describe, expect, it } from "@effect/vitest"
import { Context, Deferred, Effect, FileSystem, Fiber, Layer, Option } from "effect"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import * as Db from "../db/client.ts"
import { seedThread } from "../db/testing.ts"
import * as AgentAccounts from "./AgentAccounts.ts"
import type { PushEvent } from "../../shared/contract.ts"
import { chatFolder, type Thread } from "../../shared/domain.ts"
import { Events } from "./Events.ts"
import * as Git from "./Git.ts"
import * as GitHub from "./GitHub.ts"
import { Messages, layer as messagesLayer } from "./Messages.ts"
import * as Projects from "./Projects.ts"
import * as Settings from "./Settings.ts"
import * as Terminals from "./Terminals.ts"
import { layer as threadsLayerBase, Threads } from "./Threads.ts"
import { makeActiveWorkspace } from "./workspace.ts"
import * as Worktrees from "./Worktrees.ts"
import * as Scratch from "./Scratch.ts"
import * as Secrets from "./Secrets.ts"

const makeThreadsLayer = (
  scratch: Layer.Layer<Scratch.Scratch, never, FileSystem.FileSystem | Secrets.Secrets>,
  publish: (typeof Events.Service)["publish"] = () => Effect.void,
  fileSystem?: Layer.Layer<FileSystem.FileSystem>,
) => {
  const base = threadsLayerBase.pipe(
    Layer.provideMerge(scratch),
    Layer.provideMerge(Secrets.layer.pipe(Layer.provide(Secrets.noKeyring))),
    Layer.provideMerge(Terminals.layer),
    Layer.provideMerge(Worktrees.layer),
    Layer.provideMerge(Projects.layer),
    Layer.provideMerge(AgentAccounts.layer),
    Layer.provideMerge(Settings.layer(mkdtempSync(join(tmpdir(), "kk-threads-settings-")))),
    Layer.provide(
      SourceControl.layer
        .pipe(Layer.provideMerge(Layer.mergeAll(Git.layer, GitHub.layer)))
        .pipe(Layer.provideMerge(Layer.succeed(Events, { publish }))),
    ),
    Layer.provideMerge(Db.layer(":memory:")),
  )
  return (fileSystem === undefined ? base : base.pipe(Layer.provideMerge(fileSystem))).pipe(
    Layer.provideMerge(NodeServices.layer),
  )
}

const tmpRoot = mkdtempSync(join(tmpdir(), "kk-tmp-root-"))
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }))
const threadsLayer = makeThreadsLayer(Scratch.layer(mkdtempSync(join(tmpdir(), "kk-scratch-")), { tmpRoot }))

const sidechatRepos = mkdtempSync(join(tmpdir(), "kk-sidechat-"))
afterAll(() => rmSync(sidechatRepos, { recursive: true, force: true }))

describe("Threads", () => {
  it.effect("settling keeps the workspace and clears the pin and the snooze", () =>
    Effect.gen(function* () {
      const { threadId } = yield* seedThread({ rootPath: "/settle-keeps" })
      yield* Threads.use((threads) => threads.update({ id: threadId, pinned: true }))
      const settled = yield* Threads.use((threads) => threads.settle(threadId))
      expect(settled.status).toBe("idle")
      expect(settled.settledAt).not.toBeNull()
      expect(settled.pinnedAt).toBeNull()
      expect(settled.snoozedUntil).toBeNull()
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("renaming keeps the last activity and the snooze", () =>
    Effect.gen(function* () {
      const { threadId } = yield* seedThread({ rootPath: "/rename-keeps" })
      const snoozed = yield* Threads.use((threads) =>
        threads.update({ id: threadId, snoozedUntil: "2099-01-01T00:00:00.000Z" }),
      )
      yield* TestClock.adjust("1 minute")
      const renamed = yield* Threads.use((threads) => threads.update({ id: threadId, title: "Renamed" }))
      expect(renamed.title).toBe("Renamed")
      expect(renamed.updatedAt).toBe(snoozed.updatedAt)
      expect(renamed.snoozedUntil).toBe("2099-01-01T00:00:00.000Z")
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("refuses to settle a busy thread", () =>
    Effect.gen(function* () {
      const { threadId } = yield* seedThread({ rootPath: "/settle-busy" })
      yield* Threads.use((threads) => threads.update({ id: threadId, status: "running" }))
      const error = yield* Threads.use((threads) => threads.settle(threadId)).pipe(Effect.flip)
      expect(error._tag).toBe("ThreadBusyError")
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("a new turn and reopening both end the settled state", () =>
    Effect.gen(function* () {
      const { threadId } = yield* seedThread({ rootPath: "/settle-return" })
      yield* Threads.use((threads) => threads.settle(threadId))
      const running = yield* Threads.use((threads) => threads.update({ id: threadId, status: "running" }))
      expect(running.settledAt).toBeNull()

      yield* Threads.use((threads) => threads.update({ id: threadId, status: "idle" }))
      const settled = yield* Threads.use((threads) => threads.settle(threadId))
      const before = yield* Threads.use((threads) => threads.workStartedAt(threadId))
      const reopened = yield* Threads.use((threads) => threads.unsettle(threadId))
      expect(reopened.settledAt).toBeNull()
      expect(Date.parse(reopened.updatedAt)).toBeGreaterThanOrEqual(Date.parse(settled.updatedAt))
      expect(
        Date.parse((yield* Threads.use((threads) => threads.workStartedAt(threadId))) ?? ""),
      ).toBeGreaterThanOrEqual(Date.parse(before ?? ""))
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("marks only the threads a quit or crash left mid-turn as interrupted", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const statuses = ["running", "awaiting_approval", "idle", "limited", "interrupted"] as const
      const ids = yield* Effect.forEach(statuses, (status) =>
        Effect.gen(function* () {
          const { threadId } = yield* seedThread({ rootPath: `/reset-${status}` })
          yield* threads.update({ id: threadId, status })
          return threadId
        }),
      )

      yield* threads.resetInterrupted
      yield* threads.resetInterrupted

      const after = yield* Effect.forEach(ids, (id) => Effect.map(threads.get(id), (thread) => thread.status))
      expect(after).toStrictEqual(["interrupted", "interrupted", "idle", "limited", "interrupted"])
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("a restart says which turns it cut and which the user had stopped", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const running = Effect.gen(function* () {
        const { threadId } = yield* seedThread({ rootPath: `/cut-${randomUUID()}` })
        yield* threads.update({ id: threadId, status: "running" })
        return threadId
      })
      const cut = yield* running
      const pressed = yield* running
      yield* threads.askStop(pressed, "thread:early")
      yield* threads.askStop(pressed, "user")
      yield* threads.askStop(pressed, "thread:late")

      yield* threads.resetInterrupted

      expect(yield* threads.get(cut)).toMatchObject({
        status: "interrupted",
        lastStop: { reason: "interrupted", askedBy: null },
      })
      expect(yield* threads.get(pressed)).toMatchObject({
        status: "idle",
        lastStop: { reason: "stopped", askedBy: "user" },
      })
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("a thread from before the reason was stored has none, and a Stop on it at rest says nothing", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const sql = yield* SqlClient.SqlClient
      const { threadId } = yield* seedThread({ rootPath: "/before-reasons" })
      yield* sql`UPDATE thread SET last_stop = NULL WHERE id = ${threadId}`
      yield* threads.askStop(threadId, "user")
      expect((yield* threads.get(threadId)).lastStop ?? null).toBeNull()
      expect((yield* threads.update({ id: threadId, title: "Renamed" })).lastStop ?? null).toBeNull()
      yield* threads.archive(threadId)
      expect((yield* threads.get(threadId)).lastStop ?? null).toBeNull()
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("an agent's Stop before a start does not replace the user's reset", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { threadId } = yield* seedThread({ rootPath: "/reset-before-start" })
      yield* threads.stopBeforeStart(threadId, "reset")
      yield* threads.stopBeforeStart(threadId, "thread:late")
      expect((yield* threads.get(threadId)).lastStop).toMatchObject({ askedBy: "reset" })
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("an agent's Stop before a start does not replace the user's", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { threadId } = yield* seedThread({ rootPath: "/stop-before-start" })
      yield* threads.stopBeforeStart(threadId, "thread:early")
      expect((yield* threads.get(threadId)).lastStop).toMatchObject({ askedBy: "thread:early" })
      yield* threads.stopBeforeStart(threadId, "user")
      const pressed = (yield* threads.get(threadId)).lastStop
      yield* threads.stopBeforeStart(threadId, "thread:late")
      expect((yield* threads.get(threadId)).lastStop).toEqual(pressed)
      expect(pressed).toMatchObject({ askedBy: "user" })
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("keeps a Stop that lands during another change to the thread", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { threadId } = yield* seedThread({ rootPath: "/stop-race" })
      yield* threads.update({ id: threadId, status: "running" })
      yield* Effect.all([threads.update({ id: threadId, title: "Renamed" }), threads.askStop(threadId, "user")], {
        concurrency: "unbounded",
      })
      expect(yield* threads.get(threadId)).toMatchObject({ title: "Renamed", lastStop: { askedBy: "user" } })
      expect(yield* threads.update({ id: threadId, status: "interrupted" })).toMatchObject({
        status: "idle",
        lastStop: { reason: "stopped" },
      })
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("archiving clears the reason and keeps the number, who pressed Stop and the failures", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { threadId } = yield* seedThread({ rootPath: "/archive-reason" })
      yield* threads.update({ id: threadId, status: "running" })
      const failed = yield* threads.update({ id: threadId, status: "idle", stop: "failed" })
      expect(failed.lastStop).toMatchObject({ reason: "failed" })
      yield* threads.archive(threadId)
      expect((yield* threads.get(threadId)).lastStop).toEqual({
        seq: failed.lastStop?.seq,
        reason: null,
        askedBy: null,
        failures: 1,
      })
      expect((yield* threads.unarchive(threadId)).lastStop).toMatchObject({ reason: null, failures: 1 })
      yield* threads.update({ id: threadId, status: "running" })
      yield* threads.update({ id: threadId, status: "idle" })
      yield* threads.archive(threadId)
      expect((yield* threads.get(threadId)).lastStop?.failures).toBeUndefined()
      yield* threads.unarchive(threadId)
      yield* threads.update({ id: threadId, status: "running" })
      yield* threads.askStop(threadId, "user")
      yield* threads.update({ id: threadId, status: "idle" })
      yield* threads.archive(threadId)
      expect((yield* threads.unarchive(threadId)).lastStop).toMatchObject({ reason: null, askedBy: "user" })
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("a thread that moved here keeps the reason only when it was at rest", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { threadId } = yield* seedThread({ rootPath: "/adopt-reason" })
      const thread = yield* threads.get(threadId)
      const failed = { seq: 7, reason: "failed", askedBy: null } as const
      const limited = { seq: 8, reason: "stopped", askedBy: "user" } as const
      const idle = yield* threads.adopt({ ...thread, id: randomUUID(), lastStop: failed })
      const reset = yield* threads.adopt({ ...thread, id: randomUUID(), status: "limited", lastStop: limited })
      expect(idle.lastStop).toEqual(failed)
      expect(reset).toMatchObject({ status: "idle", lastStop: { seq: 8, reason: null, askedBy: "user" } })
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("forks a thread with the transcript up to the chosen turn", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const messages = yield* Messages
      const { threadId } = yield* seedThread({ rootPath: "/repo" })
      const at = "2026-01-01T00:00:00.000Z"
      const message = (role: "user" | "assistant", text: string, checkpoint: string | null) => ({
        id: randomUUID(),
        threadId,
        role,
        parts: [{ type: "text" as const, text }],
        createdAt: at,
        completedAt: at,
        usage: null,
        forkPoint: checkpoint === null ? null : { sessionId: "session-1", checkpoint },
      })
      const turns = [
        message("user", "first", null),
        message("assistant", "first reply", "turn-1"),
        message("user", "second", null),
        message("assistant", "second reply", "turn-2"),
      ]
      yield* Effect.forEach(turns, messages.insert, { discard: true })

      const fork = yield* threads.fork(threadId, turns[1]!.id)

      expect(fork.worktreeId).toBeNull()
      expect(fork.providerSessionId).toBeNull()
      expect(fork.forkedFrom).toStrictEqual({ sessionId: "session-1", checkpoint: "turn-1" })
      expect((yield* threads.get(fork.id)).forkedFrom).toStrictEqual(fork.forkedFrom)
      const copied = yield* messages.list(fork.id)
      expect(copied.map((copy) => copy.parts)).toStrictEqual(turns.slice(0, 2).map((turn) => turn.parts))
      expect(copied.some((copy) => turns.some((turn) => turn.id === copy.id))).toBe(false)
      expect((yield* messages.list(threadId)).length).toBe(4)
    }).pipe(Effect.provide(messagesLayer.pipe(Layer.provideMerge(threadsLayer)))),
  )

  it.effect("forks at this agent's latest turn when no message is chosen", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const messages = yield* Messages
      const { threadId } = yield* seedThread({ rootPath: "/repo" })
      const reply = (createdAt: string, checkpoint: string, owner?: { provider: "codex"; accountId: null }) => ({
        id: randomUUID(),
        threadId,
        role: "assistant" as const,
        parts: [{ type: "text" as const, text: checkpoint }],
        createdAt,
        completedAt: createdAt,
        usage: null,
        forkPoint: { sessionId: "session-1", checkpoint, ...(owner && { owner }) },
      })
      const turns = [
        reply("2026-01-01T00:00:01.000Z", "turn-1"),
        reply("2026-01-01T00:00:02.000Z", "turn-2"),
        reply("2026-01-01T00:00:03.000Z", "codex-turn", { provider: "codex", accountId: null }),
      ]
      yield* Effect.forEach(turns, messages.insert, { discard: true })

      const fork = yield* threads.fork(threadId)

      expect(fork.forkedFrom).toStrictEqual({ sessionId: "session-1", checkpoint: "turn-2" })
      expect((yield* messages.list(fork.id)).map((copy) => copy.parts)).toStrictEqual(
        turns.slice(0, 2).map((turn) => turn.parts),
      )
    }).pipe(Effect.provide(messagesLayer.pipe(Layer.provideMerge(threadsLayer)))),
  )

  it.effect("refuses to fork a thread with no finished turn", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { threadId } = yield* seedThread({ rootPath: "/repo" })
      const error = yield* threads.fork(threadId).pipe(Effect.flip)
      expect(error._tag).toBe("NotFoundError")
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("refuses to fork at a message that ended no turn", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { threadId } = yield* seedThread({ rootPath: "/repo" })
      const error = yield* threads.fork(threadId, "missing").pipe(Effect.flip)
      expect(error._tag).toBe("NotFoundError")
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("refuses to fork a turn another agent ran", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const messages = yield* Messages
      const { threadId } = yield* seedThread({ rootPath: "/repo" })
      const at = "2026-01-01T00:00:00.000Z"
      const reply = {
        id: randomUUID(),
        threadId,
        role: "assistant" as const,
        parts: [{ type: "text" as const, text: "from codex" }],
        createdAt: at,
        completedAt: at,
        usage: null,
        forkPoint: {
          sessionId: "codex-thread",
          checkpoint: "turn-1",
          owner: { provider: "codex" as const, accountId: null },
        },
      }
      yield* messages.insert(reply)
      const before = (yield* threads.list).length

      const error = yield* threads.fork(threadId, reply.id).pipe(Effect.flip)

      expect(error._tag).toBe("NotFoundError")
      expect((yield* threads.list).length).toBe(before)
    }).pipe(Effect.provide(messagesLayer.pipe(Layer.provideMerge(threadsLayer)))),
  )

  it.effect("keeps one side chat per thread in its workspace, out of the list", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const activeWorkspace = yield* makeActiveWorkspace
      const repo = join(sidechatRepos, "repo")
      const feature = join(sidechatRepos, "repo-feature")
      mkdirSync(repo)
      mkdirSync(feature)
      const { threadId, worktreeId } = yield* seedThread({
        rootPath: repo,
        worktree: { path: feature, baseRef: "main", status: "ready" },
      })

      const [side, again] = yield* Effect.all([threads.sidechat(threadId), threads.sidechat(threadId)], {
        concurrency: "unbounded",
      })

      expect(again.id).toBe(side.id)
      expect(side).toMatchObject({ sideOf: threadId, worktreeId, accessMode: "supervised", forkedFrom: null })
      expect((yield* activeWorkspace(side.id)).cwd).toBe(feature)
      expect((yield* threads.list).map((thread) => thread.id)).toStrictEqual([threadId])

      yield* threads.remove(threadId)
      expect((yield* threads.get(side.id).pipe(Effect.flip))._tag).toBe("NotFoundError")
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("rebases an unstarted side chat on its parent's agent and latest fork point", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { threadId } = yield* seedThread({ rootPath: "/repo" })
      const side = yield* threads.update({ id: (yield* threads.sidechat(threadId)).id, model: "faster" })
      const forkPoint = {
        sessionId: "session-1",
        checkpoint: "turn-1",
        owner: { provider: "claude", accountId: null },
      } as const

      const rebased = yield* threads.rebaseSidechat(side.id, yield* threads.get(threadId), forkPoint)
      expect(rebased.model).toBe("faster")
      expect(rebased.forkedFrom).toStrictEqual({ sessionId: "session-1", checkpoint: "turn-1" })
      expect(yield* threads.get(side.id)).toStrictEqual(rebased)

      const parent = yield* threads.update({ id: threadId, provider: "codex", model: "codex-model" })
      expect(yield* threads.rebaseSidechat(side.id, parent, null)).toMatchObject({
        provider: "codex",
        model: "codex-model",
        forkedFrom: null,
      })
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("lets a thread give up its worktree while its side chat is open", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const worktrees = yield* Worktrees.Worktrees
      const { threadId, worktreeId } = yield* seedThread({
        rootPath: "/repo",
        worktree: { path: "/repo-feature", baseRef: "main", status: "ready" },
      })
      yield* threads.sidechat(threadId)
      const removed = yield* worktrees.remove(worktreeId!, "force", threadId)
      expect(removed.status).toBe("removed")
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("runs a chat's side chat in the chat's own folder", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const activeWorkspace = yield* makeActiveWorkspace
      const chats = yield* Projects.Projects.use((projects) =>
        projects.ensureChats(mkdtempSync(join(tmpdir(), "kk-chats-"))),
      )
      const chat = yield* threads.create({ projectId: chats.id, title: "t", provider: "claude", model: "m" })
      const side = yield* threads.sidechat(chat.id)
      expect((yield* activeWorkspace(side.id)).cwd).toBe((yield* activeWorkspace(chat.id)).cwd)
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("list skips threads whose provider this build does not know", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const threads = yield* Threads
      const { projectId, threadId } = yield* seedThread({ rootPath: "/repo" })
      const now = "2026-01-01T00:00:00.000Z"
      yield* sql`PRAGMA ignore_check_constraints = ON`
      yield* sql`INSERT INTO thread ${sql.insert({
        id: randomUUID(),
        projectId,
        worktreeId: null,
        title: "from a newer build",
        provider: "future-agent",
        model: "future-model",
        status: "idle",
        sortIndex: 1,
        createdAt: now,
        updatedAt: now,
      })}`
      yield* sql`PRAGMA ignore_check_constraints = OFF`
      const listed = yield* threads.list
      expect(listed.map((thread) => thread.id)).toStrictEqual([threadId])
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("nests a thread one level deep under the thread that created it", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { projectId, threadId: parentId } = yield* seedThread({ rootPath: "/repo" })
      const create = (parent?: string) =>
        threads.create({ projectId, title: "t", provider: "claude", model: "m", parentId: parent })
      const child = yield* create(parentId)
      const grandchild = yield* create(child.id)
      expect(child.parentId).toBe(parentId)
      expect(grandchild.parentId).toBe(parentId)
      expect((yield* create()).parentId).toBeNull()
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("archiving a parent turns its children into top-level threads for good", () => {
    const published: Array<PushEvent> = []
    const recording = makeThreadsLayer(Scratch.layer(mkdtempSync(join(tmpdir(), "kk-scratch-"))), (event) =>
      Effect.sync(() => void published.push(event)),
    )
    return Effect.gen(function* () {
      const threads = yield* Threads
      const { projectId, threadId: parentId } = yield* seedThread({ rootPath: "/repo" })
      const child = yield* threads.create({ projectId, title: "t", provider: "claude", model: "m", parentId })
      yield* threads.archive(parentId)
      expect((yield* threads.get(child.id)).parentId).toBeNull()
      expect(published).toContainEqual({ type: "thread.updated", thread: { ...child, parentId: null } })
      yield* threads.unarchive(parentId)
      expect((yield* threads.get(child.id)).parentId).toBeNull()
    }).pipe(Effect.provide(recording))
  })

  it.effect("gives each chat a folder of its own that lives until the chat is archived", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const activeWorkspace = yield* makeActiveWorkspace
      const chats = yield* Projects.Projects.use((projects) =>
        projects.ensureChats(mkdtempSync(join(tmpdir(), "kk-chats-"))),
      )
      const create = () => threads.create({ projectId: chats.id, title: "t", provider: "claude", model: "m" })
      const [first, second] = [yield* create(), yield* create()]
      const [{ cwd }, other] = [yield* activeWorkspace(first.id), yield* activeWorkspace(second.id)]
      expect(cwd).not.toBe(other.cwd)
      expect(existsSync(cwd)).toBe(true)
      writeFileSync(join(cwd, "notes.md"), "draft")

      yield* threads.archive(first.id)
      expect(existsSync(cwd)).toBe(false)
      yield* threads.unarchive(first.id)
      expect(existsSync(cwd)).toBe(true)
      expect(existsSync(join(cwd, "notes.md"))).toBe(false)

      yield* threads.remove(second.id)
      expect(existsSync(other.cwd)).toBe(false)
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("reopening an archived chat keeps what happened while its folder was created", () => {
    const folderCreating = Deferred.makeUnsafe<void>()
    const resumeFolder = Deferred.makeUnsafe<void>()
    const paused = { path: "", armed: false }
    const real = Context.get(Effect.runSync(Effect.scoped(Layer.build(NodeFileSystem.layer))), FileSystem.FileSystem)
    const gatedFileSystem = Layer.succeed(
      FileSystem.FileSystem,
      FileSystem.FileSystem.of({
        ...real,
        makeDirectory: (path, options) =>
          paused.armed && path === paused.path
            ? Deferred.succeed(folderCreating, undefined).pipe(
                Effect.andThen(Deferred.await(resumeFolder)),
                Effect.andThen(real.makeDirectory(path, options)),
              )
            : real.makeDirectory(path, options),
      }),
    )
    const gatedLayer = makeThreadsLayer(
      Scratch.layer(mkdtempSync(join(tmpdir(), "kk-scratch-"))),
      () => Effect.void,
      gatedFileSystem,
    )
    return Effect.gen(function* () {
      const threads = yield* Threads
      const chats = yield* Projects.Projects.use((projects) =>
        projects.ensureChats(mkdtempSync(join(tmpdir(), "kk-chats-"))),
      )
      const thread = yield* threads.create({ projectId: chats.id, title: "t", provider: "claude", model: "m" })
      yield* threads.archive(thread.id)
      paused.path = chatFolder(chats.rootPath, thread.id)
      paused.armed = true
      const reopening = yield* threads.unarchive(thread.id).pipe(Effect.forkChild)
      yield* Deferred.await(folderCreating)
      yield* threads.update({
        id: thread.id,
        status: "running",
        providerSessionId: "live-session",
        queue: [{ id: "queued", text: "from another comment", attachments: [] }],
      })
      yield* Deferred.succeed(resumeFolder, undefined)

      const reopened = yield* Fiber.join(reopening)
      expect(reopened.status).toBe("running")
      expect(reopened.providerSessionId).toBe("live-session")
      expect(reopened.queue.map((message) => message.id)).toEqual(["queued"])
      expect((yield* threads.get(thread.id)).status).toBe("running")
    }).pipe(Effect.provide(gatedLayer))
  })

  it.effect("deletes a thread's scratch folder when it is archived or deleted", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const scratch = yield* Scratch.Scratch
      const archived = yield* threads.get((yield* seedThread({ rootPath: "/repo" })).threadId)
      const deleted = yield* threads.get((yield* seedThread({ rootPath: "/other" })).threadId)
      const [archivedFolder, deletedFolder] = [yield* scratch.ensure(archived), yield* scratch.ensure(deleted)]
      writeFileSync(join(archivedFolder, "experiment.py"), "print(1)")

      yield* threads.archive(archived.id)
      expect(existsSync(archivedFolder)).toBe(false)
      expect(existsSync(deletedFolder)).toBe(true)

      yield* threads.remove(deleted.id)
      expect(existsSync(deletedFolder)).toBe(false)
      yield* threads.remove(archived.id)
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("a bot keeps one active chat through archiving and reopening", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { projectId, threadId: oldest } = yield* seedThread({ rootPath: "/bot-one-chat", kind: "bot" })
      const options = { projectId, title: "Bot", provider: "claude", model: "claude-opus-5-5" } as const
      const statusOf = (id: string) => Effect.map(threads.get(id), ({ status }) => status)
      const newest = (yield* threads.create(options)).id

      yield* threads.archive(newest)
      expect(yield* statusOf(oldest)).toBe("archived")

      const fresh = yield* threads.latestActiveOrDraft(options)
      expect(fresh.status).toBe("draft")
      yield* threads.promoteDraft(fresh.id)
      expect((yield* threads.latestActiveOrDraft(options)).id).toBe(fresh.id)

      yield* threads.unarchive(newest)
      expect(yield* statusOf(fresh.id)).toBe("archived")
      expect(yield* statusOf(newest)).toBe("idle")
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect.each([
    ["pinned", true],
    ["not pinned", false],
  ] as const)("a project that is %s stays so through a reset and a reopened chat", ([name, pinned]) =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { projectId, threadId: old } = yield* seedThread({ rootPath: `/bot-pin-${name}`, kind: "bot" })
      const options = { projectId, title: "Bot", provider: "claude", model: "claude-opus-5-5" } as const
      yield* threads.update({ id: old, pinned: !pinned })
      yield* threads.archive(old)
      const draft = yield* threads.latestActiveOrDraft(options)
      yield* threads.update({ id: draft.id, pinned })
      const chat = yield* threads.promoteDraft(draft.id)
      expect((yield* threads.reset(chat.id)).thread.pinnedAt).toBe(chat.pinnedAt)
      expect(chat.pinnedAt !== null).toBe(pinned)

      expect((yield* threads.unarchive(old)).pinnedAt).toBe(chat.pinnedAt)
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("reopening a bot's chat drops the empty chat a reset started", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { projectId, threadId: chat } = yield* seedThread({ rootPath: "/bot-undo-reset", kind: "bot" })
      const options = { projectId, title: "Bot", provider: "claude", model: "claude-opus-5-5" } as const
      yield* threads.archive(chat)
      const fresh = yield* threads.latestActiveOrDraft(options)

      yield* threads.unarchive(chat)

      expect((yield* threads.get(fresh.id).pipe(Effect.flip))._tag).toBe("NotFoundError")
      expect((yield* threads.latestActiveOrDraft(options)).id).toBe(chat)
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("a bot's chat is not archived while a message waits in it", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { threadId } = yield* seedThread({ rootPath: "/bot-pending", kind: "bot" })
      yield* threads.update({ id: threadId, queue: [{ id: "waiting", text: "Later", attachments: [] }] })

      const error = yield* threads.archive(threadId).pipe(Effect.flip)

      expect(error._tag).toBe("BotChatPendingError")
      expect((yield* threads.get(threadId)).status).toBe("idle")
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("archiveIf leaves a thread and its scratch folder alone once the thread no longer qualifies", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const scratch = yield* Scratch.Scratch
      const thread = yield* threads.get((yield* seedThread({ rootPath: "/repo" })).threadId)
      const folder = yield* scratch.ensure(thread)
      yield* threads.update({ id: thread.id, pinned: true })

      const archived = yield* threads.archiveIf(thread.id, (latest) => Effect.succeed(latest.pinnedAt === null))

      expect(archived._tag).toBe("None")
      expect((yield* threads.get(thread.id)).status).toBe("idle")
      expect(existsSync(folder)).toBe(true)
      yield* threads.remove(thread.id)
    }).pipe(Effect.provide(threadsLayer)),
  )

  for (const [name, act] of [
    ["pin", (threads: Threads["Service"], id: string) => threads.update({ id, pinned: true })],
    ["reopen", (threads: Threads["Service"], id: string) => threads.unsettle(id)],
  ] as const) {
    it.effect(`a ${name} waits for an archiveIf that is still checking the thread`, () =>
      Effect.gen(function* () {
        const threads = yield* Threads
        const { threadId } = yield* seedThread({ rootPath: "/repo" })
        yield* threads.settle(threadId)
        const checking = yield* Deferred.make<void>()
        const checked = yield* Deferred.make<void>()
        const stillSettled = (latest: Thread) =>
          Deferred.succeed(checking, undefined).pipe(
            Effect.andThen(Deferred.await(checked)),
            Effect.as(latest.pinnedAt === null && latest.settledAt !== null),
          )

        const archival = yield* threads.archiveIf(threadId, stillSettled).pipe(Effect.forkChild)
        yield* Deferred.await(checking)
        const acted = yield* act(threads, threadId).pipe(Effect.forkChild({ startImmediately: true }))
        yield* Deferred.succeed(checked, undefined)
        yield* Fiber.join(archival)
        const actedOn = yield* Fiber.join(acted)

        expect(yield* threads.get(threadId)).toStrictEqual(actedOn)
        yield* threads.remove(threadId)
      }).pipe(Effect.provide(threadsLayer)),
    )
  }

  it.effect("deletes a thread's tmp folder when it is archived or deleted, and tolerates a missing one", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const scratch = yield* Scratch.Scratch
      const archived = (yield* seedThread({ rootPath: "/repo" })).threadId
      const deleted = (yield* seedThread({ rootPath: "/other" })).threadId
      const neverSpawned = (yield* seedThread({ rootPath: "/third" })).threadId
      const [archivedTmp, deletedTmp] = [
        String(yield* scratch.ensureTmp(archived)),
        String(yield* scratch.ensureTmp(deleted)),
      ]
      writeFileSync(join(archivedTmp, "test.db"), "")

      yield* threads.archive(archived)
      expect(existsSync(archivedTmp)).toBe(false)
      expect(existsSync(deletedTmp)).toBe(true)

      yield* threads.remove(deleted)
      expect(existsSync(deletedTmp)).toBe(false)
      yield* threads.archive(neverSpawned)
      yield* threads.remove(archived)
      expect(yield* scratch.ensureTmp(archived)).toBe(archivedTmp)
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.live("archives a thread without waiting for its scratch folder's files to be deleted", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const scratch = yield* Scratch.Scratch
      const thread = yield* threads.get((yield* seedThread({ rootPath: "/repo" })).threadId)
      const folder = yield* scratch.ensure(thread)
      writeFileSync(join(folder, "experiment.py"), "print(1)")

      yield* threads.archive(thread.id).pipe(Effect.timeout("5 seconds"))

      const fresh = yield* scratch.ensure(thread)
      expect(existsSync(join(fresh, "experiment.py"))).toBe(false)
    }).pipe(
      Effect.provide(
        makeThreadsLayer(
          Scratch.layer(mkdtempSync(join(tmpdir(), "kk-scratch-")), { deleteFolder: () => Effect.never }),
        ),
      ),
    ),
  )

  it.effect("reopening a project's old conversation takes along the secrets a reset kept", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const secrets = yield* Secrets.Secrets
      const { threadId } = yield* seedThread({ rootPath: "/bot-secrets", kind: "bot" })
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        INSERT INTO message (id, thread_id, role, parts, created_at)
        VALUES ('bot-secrets-1', ${threadId}, 'user', '[]', '2026-01-01T00:00:00.000Z')
      `
      yield* secrets.set(`${Secrets.threadSecretPrefix(threadId)}API_KEY`, "invented")
      const { archived } = yield* threads.reset(threadId)

      yield* threads.unarchive(archived!.id)
      expect((yield* threads.get(threadId)).status).toBe("archived")
      expect(yield* secrets.get(`${Secrets.threadSecretPrefix(archived!.id)}API_KEY`)).toEqual(Option.some("invented"))
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("a reset clears why the thread stopped, keeps the number, and gives the archived copy no reason", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { threadId } = yield* seedThread({ rootPath: "/reset-reason" })
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        INSERT INTO message (id, thread_id, role, parts, created_at)
        VALUES ('reset-reason-1', ${threadId}, 'user', '[]', '2026-01-01T00:00:00.000Z')
      `
      yield* threads.update({ id: threadId, status: "running" })
      const failed = yield* threads.update({ id: threadId, status: "idle", stop: "failed" })
      const { thread, archived } = yield* threads.reset(threadId)
      expect(thread.lastStop).toStrictEqual({ seq: failed.lastStop!.seq, reason: null, askedBy: null })
      expect((yield* threads.get(threadId)).lastStop).toEqual(thread.lastStop)
      expect((yield* threads.get(archived!.id)).lastStop ?? null).toBeNull()
      yield* threads.update({ id: threadId, status: "running" })
      const next = yield* threads.update({ id: threadId, status: "idle" })
      expect(next.lastStop!.seq).toBeGreaterThan(failed.lastStop!.seq)
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("resetting a draft archives nothing and keeps its side chat", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { projectId } = yield* seedThread({ rootPath: "/draft-reset" })
      const draft = yield* threads.draft({ projectId, title: "draft", provider: "claude", model: "m" })
      const side = yield* threads.sidechat(draft.id)

      expect(yield* threads.reset(draft.id)).toMatchObject({ archived: null, thread: { status: "draft" } })
      expect((yield* threads.get(side.id)).sideOf).toBe(draft.id)
    }).pipe(Effect.provide(threadsLayer)),
  )

  it.effect("a draft takes the next place in its project when it is sent", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const { projectId } = yield* seedThread({ rootPath: "/repo" })
      const draft = yield* threads.draft({ projectId, title: "draft", provider: "claude", model: "m" })
      const later = yield* threads.create({ projectId, title: "later", provider: "claude", model: "m" })

      const promoted = yield* threads.promoteDraft(draft.id)

      expect(promoted.status).toBe("idle")
      expect(promoted.sortIndex).toBeGreaterThan(later.sortIndex)
      expect(yield* threads.get(draft.id)).toStrictEqual(promoted)
    }).pipe(Effect.provide(threadsLayer)),
  )
})
