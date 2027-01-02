import { spawn } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { afterAll, beforeAll, describe, expect, layer } from "@effect/vitest"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import * as Db from "../db/client.ts"
import { seedThread } from "../db/testing.ts"
import { Ports, layer as portsLayer } from "./Ports.ts"

const listenerPids: Array<number> = []

const LISTENER =
  "const s = require('net').createServer().listen(0, '127.0.0.1', () => console.log(process.pid, s.address().port))"

const listenIn = (cwd: string) =>
  Effect.promise(
    () =>
      new Promise<{ port: number; pid: number }>((resolve, reject) => {
        const shell = spawn("sh", ["-c", `"$0" -e "$1" &`, process.execPath, LISTENER], {
          cwd,
          stdio: ["ignore", "pipe", "inherit"],
        })
        shell.once("error", reject)
        shell.stdout.once("data", (chunk) => {
          const [pid = -1, port = -1] = String(chunk).trim().split(" ").map(Number)
          listenerPids.push(pid)
          resolve({ port, pid })
        })
      }),
  )

const HANDOFF_LISTENER = `
const { createServer } = require("node:net")
const { spawn } = require("node:child_process")
const server = createServer().listen(0, "127.0.0.1", () => {
  console.log(process.pid, server.address().port)
  process.on("SIGUSR2", () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: ["ignore", "ignore", "ignore", server._handle.fd],
      detached: true,
    })
    child.unref()
    console.log(child.pid)
    setTimeout(() => process.exit(0), 50)
  })
})
`

const listenAndHandOff = (cwd: string) =>
  Effect.promise(() => {
    const parent = spawn("sh", ["-c", `"$0" -e "$1" &`, process.execPath, HANDOFF_LISTENER], {
      cwd,
      stdio: ["ignore", "pipe", "inherit"],
    })
    const lines = createInterface({ input: parent.stdout })[Symbol.asyncIterator]()
    return lines.next().then((first) => {
      const [pid = -1, port = -1] = String(first.value).split(" ").map(Number)
      listenerPids.push(pid)
      const handOff = Effect.promise(async () => {
        process.kill(pid, "SIGUSR2")
        const child = Number((await lines.next()).value)
        listenerPids.push(child)
        await new Promise((resolve) => parent.stdout.once("close", resolve))
        return child
      })
      return { pid, port, handOff }
    })
  })

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const portsOf = (threadId: string, options?: { readonly fresh?: boolean }) =>
  Ports.use((ports) => ports.listForThread(threadId, options)).pipe(
    Effect.map((ports) => ports.map(({ port, pid }) => ({ port, pid }))),
  )

describe.skipIf(process.platform !== "linux" && process.platform !== "darwin")("Ports.listForThread", () => {
  let base = ""
  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "kk-ports-"))
  })
  afterAll(async () => {
    for (const pid of listenerPids.filter(isAlive)) process.kill(pid)
    await rm(base, { recursive: true, force: true })
  })

  layer(portsLayer.pipe(Layer.provideMerge(Db.layer(":memory:")), Layer.provide(NodeServices.layer)))((shared) => {
    shared.effect("lists a project-root listener after the thread's worktree was removed", () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() => mkdtemp(join(base, "repo-")))
        const listener = yield* listenIn(root)
        const { threadId } = yield* seedThread({
          rootPath: root,
          worktree: { path: join(base, "gone"), baseRef: "main", status: "removed" },
        })
        expect(yield* portsOf(threadId)).toStrictEqual([listener])
      }),
    )

    shared.effect("lists the active worktree's listener and not the project root's", () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() => mkdtemp(join(base, "repo-")))
        const worktree = yield* Effect.promise(() => mkdtemp(join(base, "worktree-")))
        yield* listenIn(root)
        const listener = yield* listenIn(worktree)
        if (process.platform !== "linux") yield* TestClock.adjust("2 seconds")
        const { threadId } = yield* seedThread({
          rootPath: root,
          worktree: { path: worktree, baseRef: "main", status: "ready" },
        })
        expect(yield* portsOf(threadId)).toStrictEqual([listener])
      }),
    )

    shared.effect("lists a listener that started after the previous scan", () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() => mkdtemp(join(base, "repo-")))
        const first = yield* listenIn(root)
        if (process.platform !== "linux") yield* TestClock.adjust("2 seconds")
        const { threadId } = yield* seedThread({ rootPath: root })
        expect(yield* portsOf(threadId)).toStrictEqual([first])
        const second = yield* listenIn(root)
        if (process.platform !== "linux") yield* TestClock.adjust("2 seconds")
        expect(yield* portsOf(threadId)).toStrictEqual([first, second].toSorted((a, b) => a.port - b.port))
      }),
    )

    shared.effect.skipIf(process.platform !== "linux")(
      "sees a listener inherited by a child process on a fresh scan",
      () =>
        Effect.gen(function* () {
          const root = yield* Effect.promise(() => mkdtemp(join(base, "repo-")))
          const listener = yield* listenAndHandOff(root)
          const { threadId } = yield* seedThread({ rootPath: root })
          expect(yield* portsOf(threadId)).toStrictEqual([{ port: listener.port, pid: listener.pid }])

          const inherited = yield* listener.handOff

          expect(yield* portsOf(threadId, { fresh: true })).toStrictEqual([{ port: listener.port, pid: inherited }])
        }),
    )
  })
})
