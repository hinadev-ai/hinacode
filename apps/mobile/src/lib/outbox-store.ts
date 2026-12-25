import type { OutboxMessage, OutboxStore } from "@shared/outbox.ts"
import type { Server } from "./connection"

export interface OutboxFiles {
  readonly list: () => readonly string[]
  readonly read: (name: string) => string
  readonly setAside: (name: string) => void
  readonly write: (id: string, text: string) => void
  readonly remove: (id: string) => void
}

type Machine = Pick<Server, "id" | "environmentId" | "status">

export const machineOf = ({ id, environmentId }: Omit<Machine, "status">) => environmentId ?? id

export const machinesOf = (servers: readonly Omit<Machine, "status">[]) =>
  new Set(servers.flatMap(({ id, environmentId }) => (environmentId === null ? [id] : [id, environmentId])))

export const cameBack = (servers: readonly Machine[], previous: readonly Machine[]) =>
  servers.filter((server) => {
    const before = previous.find(({ id }) => id === server.id)
    return (
      server.status === "connected" &&
      (before?.status !== "connected" || before.environmentId !== server.environmentId)
    )
  })

function attempt<A>(failure: string, name: string, work: () => A): A | null {
  try {
    return work()
  } catch {
    console.error(failure, name)
    return null
  }
}

function parseMessage(text: string): OutboxMessage | null {
  try {
    const message = JSON.parse(text) as OutboxMessage | null
    return typeof message?.id === "string" && typeof message.seq === "number" ? message : null
  } catch {
    return null
  }
}

function readMessage(files: OutboxFiles, name: string) {
  const text = attempt("Could not read a waiting message", name, () => files.read(name))
  if (text === null) return null
  const message = parseMessage(text)
  if (message === null) {
    console.error("Set aside a damaged waiting message", name)
    attempt("Could not set aside a damaged waiting message", name, () => files.setAside(name))
  }
  return message
}

export function makeOutboxStore(files: OutboxFiles): OutboxStore {
  let loaded: Map<string, OutboxMessage> | undefined
  const messages = () =>
    (loaded ??= new Map(
      files.list().flatMap((name): [string, OutboxMessage][] => {
        const message = readMessage(files, name)
        return message === null ? [] : [[message.id, message]]
      }),
    ))
  const save = (message: OutboxMessage) => {
    const all = messages()
    files.write(message.id, JSON.stringify(message))
    all.set(message.id, message)
  }
  return {
    list: async () => [...messages().values()],
    add: async (message) =>
      save({ ...message, seq: Math.max(0, ...[...messages().values()].map(({ seq }) => seq)) + 1 }),
    change: async (id, update) => {
      const stored = messages().get(id)
      if (stored === undefined) return
      const next = update(stored)
      if (next === null) {
        files.remove(id)
        messages().delete(id)
      } else if (next !== stored) save(next)
    },
    exclusive: async (_name, work) => work(),
  }
}
