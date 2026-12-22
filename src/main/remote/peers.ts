import { Context, Effect, Layer, Schema } from "effect"
import { type RpcEnvelope, RpcMethods, type RpcRequest, type RpcResponse } from "../../shared/contract.ts"
import type { AskableMethod, ServerFrame } from "../../shared/remote.ts"
import { routes } from "../../shared/routes.ts"
import { Environments } from "../services/Environments.ts"

const ASK_TIMEOUT = "15 seconds"

interface PeerError {
  readonly message: string
}

type AskFrame = Extract<ServerFrame, { type: "ask" }>

export interface Hub {
  readonly answer: (id: number, envelope: RpcEnvelope<unknown>) => void
  readonly leave: () => void
}

export class Peers extends Context.Service<
  Peers,
  {
    readonly ask: <M extends AskableMethod>(
      method: M,
      payload: RpcRequest<M>,
    ) => Effect.Effect<RpcResponse<M>, PeerError>
    readonly join: (send: (frame: AskFrame) => void) => Hub
  }
>()("hinacode/Peers") {}

interface Joined {
  readonly send: (frame: AskFrame) => void
  readonly pending: Map<number, (envelope: RpcEnvelope<unknown>) => void>
}

const failure = (tag: string, message: string): RpcEnvelope<never> => ({ error: { tag, message } })

const uniqueById = (entries: ReadonlyArray<{ readonly id: string }>) => [
  ...new Map(entries.map((entry) => [entry.id, entry])).values(),
]

const make = Effect.gen(function* () {
  const environments = yield* Environments
  const hubs: Array<Joined> = []
  let nextId = 1

  const throughHub = (hub: Joined, method: AskableMethod, payload: unknown) =>
    Effect.callback<RpcEnvelope<unknown>>((resume) => {
      const id = nextId++
      hub.pending.set(id, (envelope) => resume(Effect.succeed(envelope)))
      hub.send({ type: "ask", id, method, ...(payload !== undefined && { payload }) })
      return Effect.sync(() => hub.pending.delete(id))
    }).pipe(
      Effect.timeoutOrElse({
        duration: ASK_TIMEOUT,
        orElse: () => Effect.succeed(failure("Timeout", "The desktop did not answer in time.")),
      }),
    )

  const throughClouds = (method: AskableMethod, payload: unknown): Effect.Effect<RpcEnvelope<unknown>> =>
    Effect.flatMap(environments.list.pipe(Effect.orElseSucceed(() => ({ clouds: [] }))), ({ clouds }) =>
      clouds.length === 0
        ? Effect.succeed(failure("NoPeers", "This machine is not connected to any other HinaCode machine."))
        : throughPairedClouds(method, payload),
    )

  const subjectOf = (method: AskableMethod, payload: unknown) => {
    const where = routes[method]
    return where.to === "owner" ? (payload as Record<string, unknown>)[where.key] : undefined
  }

  const cloudHolding = (method: AskableMethod, payload: unknown) => {
    const where = routes[method]
    const id = subjectOf(method, payload)
    return where.to === "owner" && typeof id === "string" ? environments.owner(where.entity, id) : undefined
  }

  const throughPairedClouds = (method: AskableMethod, payload: unknown): Effect.Effect<RpcEnvelope<unknown>> => {
    if (routes[method].to === "all")
      return Effect.map(environments.gather({ method, payload }), (result) => ({ result }))
    const owner = cloudHolding(method, payload)
    return owner === undefined
      ? Effect.succeed(failure("NotFoundError", `No other machine holds ${String(subjectOf(method, payload))}.`))
      : environments.forward(owner, { method, payload })
  }

  const throughHubAndClouds = (hub: Joined, method: AskableMethod, payload: unknown) => {
    if (routes[method].to !== "all")
      return cloudHolding(method, payload) === undefined
        ? throughHub(hub, method, payload)
        : throughPairedClouds(method, payload)
    return Effect.zipWith(
      throughHub(hub, method, payload),
      environments.gather({ method, payload }),
      (envelope, own): RpcEnvelope<unknown> => {
        if ("error" in envelope) return own.length === 0 ? envelope : { result: own }
        return Array.isArray(envelope.result) ? { result: uniqueById([...envelope.result, ...own]) } : envelope
      },
      { concurrent: true },
    )
  }

  const ask = <M extends AskableMethod>(method: M, payload: RpcRequest<M>) =>
    Effect.suspend(() => {
      const hub = hubs.at(-1)
      return hub === undefined ? throughClouds(method, payload) : throughHubAndClouds(hub, method, payload)
    }).pipe(
      Effect.flatMap((envelope) =>
        "error" in envelope
          ? Effect.fail<PeerError>({ message: envelope.error.message })
          : (
              Schema.decodeUnknownEffect(RpcMethods[method].response)(envelope.result) as Effect.Effect<
                RpcResponse<M>,
                Schema.SchemaError
              >
            ).pipe(
              Effect.mapError((error): PeerError => ({ message: `Unexpected answer to ${method}: ${error.message}` })),
            ),
      ),
    )

  const join = (send: (frame: AskFrame) => void): Hub => {
    const joined: Joined = { send, pending: new Map() }
    hubs.push(joined)
    return {
      answer: (id, envelope) => {
        joined.pending.get(id)?.(envelope)
        joined.pending.delete(id)
      },
      leave: () => {
        hubs.splice(hubs.indexOf(joined), 1)
        for (const settle of joined.pending.values()) settle(failure("HubGone", "The desktop disconnected."))
        joined.pending.clear()
      },
    }
  }

  return Peers.of({ ask, join })
})

export const layer = Layer.effect(Peers, make)
