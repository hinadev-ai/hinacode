import type { OutboxMessage, OutboxStore } from "@shared/outbox.ts"

export interface OutboxFiles {
  readonly read: () => readonly string[]
  readonly write: (id: string, text: string) => void
  readonly remove: (id: string) => void
}

export function makeOutboxStore(files: OutboxFiles): OutboxStore {
  let loaded: Map<string, OutboxMessage> | undefined
  const messages = () =>
    (loaded ??= new Map(
      files.read().map((text) => {
        const message = JSON.parse(text) as OutboxMessage
        return [message.id, message]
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
