import { Effect, Layer } from "effect"
import { expect, test } from "vitest"
import { Environments } from "../services/Environments.ts"
import { layer, Peers } from "./peers.ts"

const machine = (id: string) => ({ id, name: id, status: "connected" as const, projectIds: [] })

const cloud = Layer.mock(Environments, {
  deviceKey: "",
  gather: () => Effect.succeed([machine("sandbox"), machine("shared")]),
  owner: (_, id) => (id === "sandbox-thread" ? "sandbox" : undefined),
  forward: (environmentId) => Effect.succeed({ error: { tag: "Test", message: `asked ${environmentId}` } }),
})

const askThroughHub = <A>(
  answer: { result: unknown } | { error: { tag: string; message: string } },
  ask: (peers: typeof Peers.Service) => A,
) =>
  Peers.use((peers) => {
    const hub = peers.join((frame) => hub.answer(frame.id, answer))
    return ask(peers) as Effect.Effect<unknown, { message: string }>
  }).pipe(Effect.provide(Layer.provide(layer, cloud)), Effect.runPromise)

test("a machine with a hub still sees the sandboxes it paired itself", async () => {
  const seen = await askThroughHub({ result: [machine("desktop"), machine("shared")] }, (peers) =>
    peers.ask("machines.list", undefined),
  )
  expect(seen).toMatchObject([{ id: "desktop" }, { id: "shared" }, { id: "sandbox" }])
})

test("a hub that fails does not hide the sandboxes this machine paired", async () => {
  const seen = await askThroughHub({ error: { tag: "Gone", message: "gone" } }, (peers) =>
    peers.ask("machines.list", undefined),
  )
  expect(seen).toMatchObject([{ id: "sandbox" }, { id: "shared" }])
})

test("a call about a thread goes to the machine that holds it, and to the hub when none here does", async () => {
  const interrupt = (threadId: string) =>
    askThroughHub({ error: { tag: "Test", message: "asked the hub" } }, (peers) =>
      peers.ask("threads.interrupt", { threadId }),
    )
  await expect(interrupt("sandbox-thread")).rejects.toThrow("asked sandbox")
  await expect(interrupt("desktop-thread")).rejects.toThrow("asked the hub")
})
