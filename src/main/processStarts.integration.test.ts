import { subscribe, unsubscribe } from "node:diagnostics_channel"
import { NodeChildProcessSpawner, NodeFileSystem, NodePath, NodeServices } from "@effect/platform-node"
import { expect, it } from "@effect/vitest"
import { Effect, FileSystem, Layer } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { oneStartPerTurnLayer } from "./processStarts.ts"

const START_CHANNEL = "tracing:child_process.spawn:start"

const recordTurnOfEachStart = Effect.gen(function* () {
  const turns: Array<number> = []
  let turn = 0
  yield* Effect.sync(() => turn++).pipe(Effect.forever, Effect.forkScoped)
  const record = () => turns.push(turn)
  yield* Effect.acquireRelease(
    Effect.sync(() => subscribe(START_CHANNEL, record)),
    () => Effect.sync(() => unsubscribe(START_CHANNEL, record)),
  )
  return turns
})

it.live("processes asked for at once start in separate turns of the event loop", () =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const turns = yield* recordTurnOfEachStart
    const names = ["a", "b", "c", "d", "e", "f"]

    const outputs = yield* Effect.forEach(names, (name) => spawner.string(ChildProcess.make("echo", [name])), {
      concurrency: "unbounded",
    })

    expect(outputs).toEqual(names.map((name) => `${name}\n`))
    expect(turns).toHaveLength(names.length)
    expect(new Set(turns).size).toBe(names.length)
  }).pipe(Effect.scoped, Effect.provide(Layer.provideMerge(oneStartPerTurnLayer, NodeServices.layer))),
)

it.live("a folder that never answers holds up only its own command", () => {
  const stuck = "/stuck"
  const filesWithStuckFolder = Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (files) => ({
      ...files,
      access: (path: string) => (path === stuck ? Effect.never : files.access(path)),
    })),
  ).pipe(Layer.provide(NodeFileSystem.layer))
  const spawner = oneStartPerTurnLayer.pipe(
    Layer.provideMerge(NodeChildProcessSpawner.layer),
    Layer.provide(Layer.merge(filesWithStuckFolder, NodePath.layer)),
  )
  return Effect.gen(function* () {
    const { string } = yield* ChildProcessSpawner.ChildProcessSpawner
    yield* Effect.forkScoped(string(ChildProcess.make("echo", ["never"], { cwd: stuck })), { startImmediately: true })

    expect(yield* string(ChildProcess.make("echo", ["here"], { cwd: process.cwd() }))).toBe("here\n")
  }).pipe(Effect.scoped, Effect.provide(spawner))
})
