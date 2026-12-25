import type { OutboxMessage, OutboxStore } from "../../shared/outbox.ts"

const NAME = "hinacode.outbox"
const MESSAGES = "messages"

const settled = <A>(request: IDBRequest<A>) =>
  new Promise<A>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error("The browser storage failed"))
  })

let opened: Promise<IDBDatabase> | undefined

const open = () => {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(MESSAGES, { keyPath: "id" })
    request.onsuccess = () => {
      request.result.onclose = () => {
        opened = undefined
      }
      resolve(request.result)
    }
    request.onerror = () => reject(request.error ?? new Error("The browser storage did not open"))
  }).catch((cause: unknown) => {
    opened = undefined
    throw cause
  })
  return opened
}

const write = async (work: (messages: IDBObjectStore) => Promise<void>) => {
  const transaction = (await open()).transaction(MESSAGES, "readwrite", { durability: "strict" })
  const committed = new Promise<void>((resolve, reject) => {
    const fail = () => reject(transaction.error ?? new Error("The browser storage did not save"))
    transaction.oncomplete = () => resolve()
    transaction.onabort = fail
    transaction.onerror = fail
  })
  await Promise.all([work(transaction.objectStore(MESSAGES)), committed])
}

const readAll = (messages: IDBObjectStore) => settled<OutboxMessage[]>(messages.getAll())

export const makeOutboxStore = (tabs: Pick<BroadcastChannel, "postMessage">): OutboxStore => ({
  list: async () => readAll((await open()).transaction(MESSAGES).objectStore(MESSAGES)),
  add: async (message) => {
    await write(async (messages) => {
      const seq = Math.max(0, ...(await readAll(messages)).map((stored) => stored.seq)) + 1
      await settled(messages.add({ ...message, seq } satisfies OutboxMessage))
    })
    tabs.postMessage("added")
  },
  change: async (id, update) => {
    await write(async (messages) => {
      const stored = await settled<OutboxMessage | undefined>(messages.get(id))
      if (stored === undefined) return
      const next = update(stored)
      if (next === null) await settled(messages.delete(id))
      else if (next !== stored) await settled(messages.put(next))
    })
    tabs.postMessage("changed")
  },
  exclusive: async (name, work) => {
    await navigator.locks.request(`${NAME} ${name}`, work)
  },
})

export const outboxTabs = () => new BroadcastChannel(NAME)

export const clearOutbox = () => write(async (messages) => settled(messages.clear()))
