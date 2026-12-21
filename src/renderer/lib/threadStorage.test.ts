import { expect, test } from "@effect/vitest"
import { threadPartitionedStorage, withForeignEntries } from "./threadStorage.ts"

const KEY = "hinacode.drafts"

const memoryStorage = () => {
  const values = new Map<string, string>()
  return {
    values,
    storage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    } as Storage,
  }
}

const write = (byThreadId: Record<string, string>) => JSON.stringify({ state: { byThreadId }, version: 0 })

test("two windows saving the same store keep each other's threads", () => {
  const { values, storage } = memoryStorage()
  const main = threadPartitionedStorage(storage, "byThreadId", (threadId) => threadId !== "a")
  const popped = threadPartitionedStorage(storage, "byThreadId", (threadId) => threadId === "a")

  void main.setItem(KEY, write({ a: "stale", b: "main" }))
  void popped.setItem(KEY, write({ a: "window", b: "stale" }))
  void main.setItem(KEY, write({ a: "stale", b: "main again" }))

  expect(JSON.parse(values.get(KEY) ?? "")).toStrictEqual({
    state: { byThreadId: { a: "window", b: "main again" } },
    version: 0,
  })
})

test("a window leaves the entries it never changed, even for threads it thinks it owns", () => {
  const { values, storage } = memoryStorage()
  values.set(KEY, write({ s: "side chat before" }))
  const main = threadPartitionedStorage(storage, "byThreadId", () => true)
  void main.getItem(KEY)
  values.set(KEY, write({ s: "side chat typed in a thread window" }))

  void main.setItem(KEY, write({ s: "side chat before", b: "main" }))

  expect(JSON.parse(values.get(KEY) ?? "")).toStrictEqual({
    state: { byThreadId: { s: "side chat typed in a thread window", b: "main" } },
    version: 0,
  })
})

test("a damaged save is replaced by the threads this window owns", () => {
  const { values, storage } = memoryStorage()
  values.set(KEY, "{")
  void threadPartitionedStorage(storage, "byThreadId", () => true).setItem(KEY, write({ b: "main" }))
  expect(JSON.parse(values.get(KEY) ?? "")).toStrictEqual({ state: { byThreadId: { b: "main" } }, version: 0 })
})

test("a window follows another window's entries and keeps its own", () => {
  const owns = (threadId: string) => threadId === "b"
  expect(withForeignEntries({ a: "sent long ago", b: "mine" }, { b: "stale", c: "theirs" }, owns)).toStrictEqual({
    b: "mine",
    c: "theirs",
  })
})

test("saving the same state again leaves storage alone", () => {
  const { storage } = memoryStorage()
  let writes = 0
  const counted = { ...storage, setItem: (key: string, value: string) => (writes++, storage.setItem(key, value)) }
  const main = threadPartitionedStorage(counted as Storage, "byThreadId", () => true)

  void main.setItem(KEY, write({ a: "files" }))
  void main.setItem(KEY, write({ a: "files" }))
  void main.setItem(KEY, write({ a: "changes" }))

  expect(writes).toBe(2)
})
