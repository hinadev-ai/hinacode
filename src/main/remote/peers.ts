import { Context, Effect, Layer, Schema } from "effect"
import { type RpcEnvelope, RpcMethods, type RpcRequest, type RpcResponse } from "../../shared/contract.ts"
import { AskableMethod, type ServerFrame } from "../../shared/remote.ts"
import { routes } from "../../shared/routes.ts"
import { Environments } from "../services/Environments.ts"

const ASK_TIMEOUT = "15 seconds"
const DELIVERY_TIMEOUT = "5 minutes"

interface PeerError {
  readonly message: string
}

type PairedMethod =
  | AskableMethod
  | "threads.queue"
  | "threads.continue"
  | "threads.settle"
  | "threads.unsettle"
  | "threads.archive"
  | "threads.unarchive"
  | "approvals.respond"
  | "questions.respond"
  | "artifacts.list"
  | "artifacts.file"
  | "artifacts.feedback"
  | "artifacts.readData"

type DeliveryMethod = Extract<AskableMethod, `files.receive.${string}`>

const isAskable = Schema.is(AskableMethod)

type AskFrame = Extract<ServerFrame, { type: "ask" }>

export interface Hub {
  readonly answer: (id: number, envelope: RpcEnvelope<unknown>) => void
  readonly leave: () => void
}

export interface Courier {
  readonly machines: Effect.Effect<RpcResponse<"machines.list">>
  readonly deliver: (machine: string, method: DeliveryMethod, payload: unknown) => Effect.Effect<RpcEnvelope<unknown>>
}

export class Peers extends Context.Service<
  Peers,
  {
    readonly ask: <M extends PairedMethod>(
      method: M,
      payload: RpcRequest<M>,
    ) => Effect.Effect<RpcResponse<M>, PeerError>
    readonly courier: () => Courier | undefined
    readonly join: (send: (frame: AskFrame) => void, deliversFiles: boolean) => Hub
  }
>()("hinacode/Peers") {}

interface Joined {
  readonly deliversFiles: boolean
  readonly send: (frame: AskFrame) => void
  readonly pending: Map<number, (envelope: RpcEnvelope<unknown>) => void>
}

const failure = (tag: string, message: string): RpcEnvelope<never> => ({ error: { tag, message } })

const uniqueById = (entries: ReadonlyArray<{ readonly id: string }>) =>
  entries.filter(({ id }, index) => entries.findIndex((entry) => entry.id === id) === index)

const make = Effect.gen(function* () {
  const environments = yield* Environments
  const hubs: Array<Joined> = []
  let nextId = 1

  const throughHub = (hub: Joined, method: PairedMethod, payload: unknown, machine?: string) =>
    !isAskable(method)
      ? Effect.succeed(
          failure(
            "NotPaired",
            "Only a machine paired with that thread's machine can do this. Try it from the desktop.",
          ),
        )
      : Effect.callback<RpcEnvelope<unknown>>((resume) => {
          const id = nextId++
          hub.pending.set(id, (envelope) => resume(Effect.succeed(envelope)))
          hub.send({
            type: "ask",
            id,
            method,
            ...(payload !== undefined && { payload }),
            ...(machine !== undefined && { machine }),
          })
          return Effect.sync(() => hub.pending.delete(id))
        }).pipe(
          Effect.timeoutOrElse({
            duration: machine === undefined ? ASK_TIMEOUT : DELIVERY_TIMEOUT,
            orElse: () => Effect.succeed(failure("Timeout", "The desktop did not answer in time.")),
          }),
        )

  const throughClouds = (method: PairedMethod, payload: unknown): Effect.Effect<RpcEnvelope<unknown>> =>
    Effect.flatMap(environments.list.pipe(Effect.orElseSucceed(() => ({ clouds: [] }))), ({ clouds }) =>
      clouds.length === 0
        ? Effect.succeed(failure("NoPeers", "This machine is not connected to any other HinaCode machine."))
        : throughPairedClouds(method, payload),
    )

  const subjectOf = (method: PairedMethod, payload: unknown) => {
    const where = routes[method]
    return where.to === "owner" ? (payload as Record<string, unknown>)[where.key] : undefined
  }

  const cloudHolding = (method: PairedMethod, payload: unknown) => {
    const where = routes[method]
    const id = subjectOf(method, payload)
    return where.to === "owner" && typeof id === "string" ? environments.owner(where.entity, id) : undefined
  }

  const throughPairedClouds = (method: PairedMethod, payload: unknown): Effect.Effect<RpcEnvelope<unknown>> => {
    if (routes[method].to === "all")
      return Effect.map(environments.gather({ method, payload }), (result) => ({ result }))
    const owner = cloudHolding(method, payload)
    return owner === undefined
      ? Effect.succeed(failure("NotFoundError", `No other machine holds ${String(subjectOf(method, payload))}.`))
      : environments.forward(owner, { method, payload })
  }

  const isConnected = (environmentId: string) =>
    environments.list.pipe(
      Effect.map(({ clouds }) => clouds.some(({ id, status }) => id === environmentId && status === "connected")),
      Effect.orElseSucceed(() => false),
    )

  const throughHubAndClouds = (hub: Joined, method: PairedMethod, payload: unknown) =>
    Effect.gen(function* () {
      if (routes[method].to === "all") {
        const [envelope, own] = yield* Effect.all(
          [throughHub(hub, method, payload), environments.gather({ method, payload })],
          { concurrency: "unbounded" },
        )
        if ("error" in envelope) return own.length === 0 ? envelope : { result: own }
        return Array.isArray(envelope.result) ? { result: uniqueById([...envelope.result, ...own]) } : envelope
      }
      const owner = cloudHolding(method, payload)
      if (owner === undefined) return yield* throughHub(hub, method, payload)
      if (!isAskable(method) || (yield* isConnected(owner))) return yield* throughPairedClouds(method, payload)
      const envelope = yield* throughHub(hub, method, payload)
      const isUnknownToHub = "error" in envelope && envelope.error.tag === "NotFoundError"
      return isUnknownToHub ? yield* throughPairedClouds(method, payload) : envelope
    })

  const ask = <M extends PairedMethod>(method: M, payload: RpcRequest<M>) =>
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

  const courier = (): Courier | undefined => {
    const hub = hubs.findLast(({ deliversFiles }) => deliversFiles)
    if (hub === undefined) return undefined
    return {
      machines: Effect.flatMap(throughHub(hub, "machines.list", undefined), (envelope) =>
        "error" in envelope
          ? Effect.succeed([])
          : Schema.decodeUnknownEffect(RpcMethods["machines.list"].response)(envelope.result).pipe(
              Effect.orElseSucceed(() => []),
            ),
      ),
      deliver: (machine, method, payload) =>
        Effect.suspend(() =>
          hubs.includes(hub)
            ? throughHub(hub, method, payload, machine)
            : Effect.succeed(failure("HubGone", "The desktop disconnected.")),
        ),
    }
  }

  const join = (send: (frame: AskFrame) => void, deliversFiles: boolean): Hub => {
    const joined: Joined = { deliversFiles, send, pending: new Map() }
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

  return Peers.of({ ask, join, courier })
})

export const layer = Layer.effect(Peers, make)
