import { expect, test, vi } from "@effect/vitest"
import {
  debouncedStateStorage,
  debouncedThreadPersistStorage,
  threadPartitionedStorage,
  withForeignEntries,
} from "./threadStorage.ts"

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

test("debouncedThreadPersistStorage defers JSON.stringify until flush and merges only dirty owned keys", () => {
  vi.useFakeTimers()
  try {
    const { values, storage } = memoryStorage()
    values.set(KEY, write({ foreign: "other window", untouched: "kept" }))
    const stringifySpy = vi.spyOn(JSON, "stringify")
    const parseSpy = vi.spyOn(JSON, "parse")
    const setItemSpy = vi.spyOn(storage, "setItem")

    const persisted = debouncedThreadPersistStorage<{ readonly byThreadId: Readonly<Record<string, string>> }>(
      storage,
      "byThreadId",
      (threadId) => threadId !== "foreign",
      250,
    )
    const initial = persisted.getItem(KEY)
    const untouchedValue = initial?.state.byThreadId["untouched"] ?? "kept"
    stringifySpy.mockClear()
    parseSpy.mockClear()
    setItemSpy.mockClear()

    persisted.setItem(KEY, {
      state: { byThreadId: { foreign: "stale", untouched: untouchedValue, a: "h" } },
      version: 0,
    })
    persisted.setItem(KEY, {
      state: { byThreadId: { foreign: "stale", untouched: untouchedValue, a: "he" } },
      version: 0,
    })
    persisted.setItem(KEY, {
      state: { byThreadId: { foreign: "stale", untouched: untouchedValue, a: "hel" } },
      version: 0,
    })

    expect(stringifySpy).not.toHaveBeenCalled()
    expect(setItemSpy).not.toHaveBeenCalled()

    vi.advanceTimersByTime(250)

    expect(setItemSpy).toHaveBeenCalledTimes(1)
    expect(parseSpy).not.toHaveBeenCalled()
    expect(JSON.parse(values.get(KEY) ?? "")).toStrictEqual({
      state: { byThreadId: { foreign: "other window", untouched: "kept", a: "hel" } },
      version: 0,
    })

    setItemSpy.mockClear()
    persisted.setItem(KEY, {
      state: { byThreadId: { foreign: "stale", untouched: untouchedValue, a: "hel" } },
      version: 0,
    })
    persisted.flush()
    expect(setItemSpy).not.toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})

test("a save that does not fit is tried again with the next one", () => {
  const { values, storage } = memoryStorage()
  const persisted = debouncedThreadPersistStorage<{ readonly byThreadId: Readonly<Record<string, string>> }>(
    storage,
    "byThreadId",
    () => true,
    250,
  )
  vi.spyOn(storage, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Storage is full", "QuotaExceededError")
  })
  persisted.setItem(KEY, { state: { byThreadId: { large: "sent", other: "edited" } }, version: 0 })
  persisted.flush()
  expect(values.size).toBe(0)

  persisted.setItem(KEY, { state: { byThreadId: { other: "edited" } }, version: 0 })
  persisted.flush()
  expect(JSON.parse(values.get(KEY) ?? "")).toStrictEqual({ state: { byThreadId: { other: "edited" } }, version: 0 })
})

test("debouncedStateStorage serves pending reads, coalesces writes, handles removeItem, and flushes", () => {
  vi.useFakeTimers()
  try {
    const { values, storage } = memoryStorage()
    const setItemSpy = vi.spyOn(storage, "setItem")
    const removeItemSpy = vi.spyOn(storage, "removeItem")
    const debounced = debouncedStateStorage(storage, 250)

    void debounced.setItem("k", "v1")
    void debounced.setItem("k", "v2")
    expect(debounced.getItem("k")).toBe("v2")
    expect(setItemSpy).not.toHaveBeenCalled()

    vi.advanceTimersByTime(250)
    expect(setItemSpy).toHaveBeenCalledTimes(1)
    expect(values.get("k")).toBe("v2")

    void debounced.removeItem("k")
    expect(debounced.getItem("k")).toBeNull()
    expect(removeItemSpy).not.toHaveBeenCalled()

    debounced.flush()
    expect(removeItemSpy).toHaveBeenCalledTimes(1)
    expect(values.has("k")).toBe(false)
  } finally {
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})
