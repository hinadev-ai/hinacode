import { Effect, Layer } from "effect"
import { expect, test } from "vitest"
import { Environments } from "../services/Environments.ts"
import { layer, Peers } from "./peers.ts"

const machine = (id: string) => ({ id, name: id, status: "connected" as const, projectIds: [] })

const cloud = Layer.mock(Environments, {
  deviceKey: "",
  list: Effect.succeed({ clouds: [{ id: "sandbox", status: "connected" }] } as never),
  gather: () => Effect.succeed([machine("sandbox"), machine("shared")]),
  owner: (_, id) => ({ "sandbox-thread": "sandbox", "sleeping-thread": "sleeping" })[id],
  forward: (environmentId) => Effect.succeed({ error: { tag: "Test", message: `asked ${environmentId}` } }),
})

const askThroughHub = <A>(
  answer: { result: unknown } | { error: { tag: string; message: string } },
  ask: (peers: typeof Peers.Service) => A,
) =>
  Peers.use((peers) => {
    const hub = peers.join((frame) => hub.answer(frame.id, answer), false)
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

test("a thread on a machine that is not connected here goes through the hub, unless the hub does not know it", async () => {
  const interrupt = (tag: string) =>
    askThroughHub({ error: { tag, message: "asked the hub" } }, (peers) =>
      peers.ask("threads.interrupt", { threadId: "sleeping-thread" }),
    )
  await expect(interrupt("Test")).rejects.toThrow("asked the hub")
  await expect(interrupt("NotFoundError")).rejects.toThrow("asked sleeping")
})

test("answering an approval never goes through the hub", async () => {
  const respond = askThroughHub({ result: undefined }, (peers) =>
    peers.ask("approvals.respond", { requestId: "elsewhere", decision: "allow" }),
  )
  await expect(respond).rejects.toThrow("Only a machine paired")
})

test("a transfer stays with the desktop it started through, and ends when that one leaves", async () => {
  const asked: Array<string> = []
  const outcome = await Peers.use((peers) =>
    Effect.gen(function* () {
      const joinAs = (name: string, deliversFiles: boolean) => {
        const hub = peers.join((frame) => {
          asked.push(`${name} ${frame.method} for ${frame.machine}`)
          hub.answer(frame.id, { result: null })
        }, deliversFiles)
        return hub
      }
      joinAs("old", false)
      expect(peers.courier()).toBeUndefined()
      const first = joinAs("first", true)
      const courier = peers.courier()!
      joinAs("second", true)
      yield* courier.deliver("studio", "files.receive.cancel", { id: "1" })
      first.leave()
      return yield* courier.deliver("studio", "files.receive.cancel", { id: "1" })
    }),
  ).pipe(Effect.provide(Layer.provide(layer, cloud)), Effect.runPromise)
  expect(asked).toStrictEqual(["first files.receive.cancel for studio"])
  expect(outcome).toMatchObject({ error: { tag: "HubGone" } })
})
