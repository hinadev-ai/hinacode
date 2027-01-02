import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer, Tracer } from "effect"
import { TestClock } from "effect/testing"
import * as Db from "../db/client.ts"
import { makeEventsLayer } from "./Events.ts"
import * as Git from "./Git.ts"
import * as GitHub from "./GitHub.ts"
import * as Projects from "./Projects.ts"
import { layer as settingsLayer } from "./Settings.ts"
import * as SourceControl from "./SourceControl.ts"
import * as Worktrees from "./Worktrees.ts"
import { Devices, devicesLayer } from "./devices/Devices.ts"
import { makeLimrunDriver } from "./devices/limrun.ts"
import { unavailableDriver } from "./devices/unavailable.ts"

const makeCountingTracer = () => {
  const queries: Array<string> = []
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options)
      const originalAttribute = span.attribute.bind(span)
      span.attribute = (key: string, value: unknown) => {
        if (key === "db.query.text" && typeof value === "string") queries.push(value)
        return originalAttribute(key, value)
      }
      return span
    },
  })
  return { queries, layer: Layer.succeed(Tracer.Tracer, tracer) }
}

describe("empty-DB idle polling", () => {
  it.effect("runs zero SQL queries across idle background ticks on an empty database", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.sync(() => mkdtempSync(join(tmpdir(), "hinacode-idle-poll-"))),
          (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
        )
        const counter = makeCountingTracer()
        const infra = Layer.mergeAll(
          Db.layer(":memory:"),
          makeEventsLayer(() => {}),
          NodeServices.layer,
        )
        const git = Layer.mergeAll(Git.layer, GitHub.layer, settingsLayer(dir)).pipe(Layer.provideMerge(infra))
        const scm = SourceControl.layer.pipe(Layer.provideMerge(git))
        const projects = Projects.layer.pipe(Layer.provideMerge(scm))
        const worktrees = Worktrees.layer.pipe(Layer.provideMerge(projects))
        const devices = devicesLayer({
          drivers: {
            ios: unavailableDriver({ kind: "ready" }),
            android: unavailableDriver({ kind: "ready" }),
            limrun: makeLimrunDriver(() => Promise.resolve(null)),
          },
          uploadsDir: join(dir, "uploads"),
        }).pipe(Layer.provideMerge(git))

        yield* Effect.gen(function* () {
          yield* Devices
          yield* Worktrees.Worktrees
          counter.queries.length = 0

          yield* TestClock.adjust("5 minutes")
          yield* Effect.yieldNow

          expect(counter.queries).toStrictEqual([])
        }).pipe(Effect.provide(Layer.mergeAll(worktrees, devices).pipe(Layer.provide(counter.layer))))
      }),
    ),
  )
})
