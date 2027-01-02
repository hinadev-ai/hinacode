import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Deferred, Effect, Fiber, Layer } from "effect"
import { expect, test } from "vitest"
import type { RpcEnvelope } from "../../shared/contract.ts"
import { RemoteAccess } from "../remote/access.ts"
import { Peers } from "../remote/peers.ts"
import { Environments } from "./Environments.ts"
import { WindowPush } from "./Events.ts"
import { FileReceiver } from "./FileReceiver.ts"
import { Files } from "./Files.ts"
import { FileSender, layer } from "./FileSender.ts"

test("cancelling before the target answers still removes the file there", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kk-file-sender-"))
  const path = join(dir, "plan.txt")
  writeFileSync(path, "plan")
  const calls: Array<unknown> = []

  await Effect.gen(function* () {
    const asked = yield* Deferred.make<void>()
    const answer = yield* Deferred.make<RpcEnvelope<unknown>>()
    const environments = Layer.mock(Environments, {
      deviceKey: "",
      owner: () => undefined,
      list: Effect.succeed({ clouds: [{ id: "studio", name: "studio", status: "connected" }] } as never),
      forward: (_, { method, payload }) => {
        calls.push(method === "files.receive.cancel" ? { method, payload } : { method })
        return method === "files.receive.begin"
          ? Effect.andThen(Deferred.succeed(asked, undefined), Deferred.await(answer))
          : Effect.succeed({ result: null })
      },
    })
    const services = Layer.mergeAll(
      environments,
      Layer.mock(Peers, { courier: () => undefined, join: () => ({ answer: () => {}, leave: () => {} }) }),
      Layer.mock(FileReceiver, {}),
      Layer.mock(Files, {}),
      Layer.mock(WindowPush, { send: () => Effect.void }),
      Layer.mock(RemoteAccess, { identity: { id: "laptop", name: "laptop" } } as never),
    )
    yield* Effect.gen(function* () {
      const sender = yield* FileSender
      const { id } = yield* sender.start({ sources: [{ path }], machine: "studio" })
      yield* Deferred.await(asked)
      const cancelling = yield* Effect.forkChild(sender.cancel(id), { startImmediately: true })
      yield* Deferred.succeed(answer, { result: { id: "receiving-1" } })
      yield* Fiber.join(cancelling)
      expect((yield* sender.list)[0]?.state).toStrictEqual({ status: "cancelled" })
    }).pipe(Effect.provide(Layer.provide(layer, services)))
  }).pipe(Effect.runPromise)

  rmSync(dir, { recursive: true, force: true })
  expect(calls).toStrictEqual([
    { method: "files.receive.begin" },
    { method: "files.receive.cancel", payload: { id: "receiving-1" } },
  ])
})
