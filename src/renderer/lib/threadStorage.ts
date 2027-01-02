import type { PersistStorage, StateStorage, StorageValue } from "zustand/middleware"

type Entries = Readonly<Record<string, unknown>>

interface Persisted {
  readonly state: Readonly<Record<string, unknown>>
  readonly version?: number
}

const parse = (text: string | null): Persisted | null => {
  if (text === null) return null
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null && "state" in value ? (value as Persisted) : null
  } catch {
    return null
  }
}

const entriesOf = (persisted: Persisted | null, field: string): Entries => {
  const entries = persisted?.state[field]
  return typeof entries === "object" && entries !== null ? (entries as Entries) : {}
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

export const storedEntries = (text: string | null, field: string): Entries => entriesOf(parse(text), field)

export const withForeignEntries = <V>(
  current: Readonly<Record<string, V>>,
  stored: Readonly<Record<string, V>>,
  owns: (threadId: string) => boolean,
): Record<string, V> => ({
  ...Object.fromEntries(Object.entries(current).filter(([threadId]) => owns(threadId))),
  ...Object.fromEntries(Object.entries(stored).filter(([threadId]) => !owns(threadId))),
})

export const storedThreadEntry = (backing: Storage, name: string, field: string, threadId: string): unknown =>
  entriesOf(parse(backing.getItem(name)), field)[threadId]

export const threadPartitionedStorage = (
  backing: Storage,
  field: string,
  owns: (threadId: string) => boolean,
): StateStorage => {
  let written: Entries = {}
  let lastValue: string | null = null
  let lastBackingText: string | null = null
  let cachedBackingEntries: Entries = {}

  const readBackingEntries = (name: string): Entries => {
    const raw = backing.getItem(name)
    if (raw === lastBackingText) return cachedBackingEntries
    lastBackingText = raw
    cachedBackingEntries = entriesOf(parse(raw), field)
    return cachedBackingEntries
  }

  return {
    getItem: (name) => {
      const text = backing.getItem(name)
      lastBackingText = text
      const entries = entriesOf(parse(text), field)
      cachedBackingEntries = entries
      written = entries
      return text
    },
    setItem: (name, value) => {
      if (value === lastValue) return
      lastValue = value
      const next = parse(value)
      if (next === null) {
        lastBackingText = value
        cachedBackingEntries = {}
        return backing.setItem(name, value)
      }
      const mine = entriesOf(next, field)
      const merged: Record<string, unknown> = { ...readBackingEntries(name) }
      for (const threadId of new Set([...Object.keys(written), ...Object.keys(mine)])) {
        if (!owns(threadId) || same(written[threadId], mine[threadId])) continue
        if (threadId in mine) merged[threadId] = mine[threadId]
        else delete merged[threadId]
      }
      written = mine
      const serialized = JSON.stringify({ ...next, state: { ...next.state, [field]: merged } })
      lastBackingText = serialized
      cachedBackingEntries = merged
      backing.setItem(name, serialized)
    },
    removeItem: (name) => {
      lastValue = null
      lastBackingText = null
      cachedBackingEntries = {}
      written = {}
      backing.removeItem(name)
    },
  }
}

export const debouncedThreadPersistStorage = <S extends object>(
  backing: Storage,
  field: keyof S & string,
  owns: (threadId: string) => boolean,
  delayMs: number,
): Omit<PersistStorage<S>, "getItem"> & {
  readonly getItem: (name: string) => StorageValue<S> | null
  readonly flush: () => void
} => {
  const pending = new Map<string, StorageValue<S> | null>()
  const writtenByName = new Map<string, Entries>()
  const lastBackingTextByName = new Map<string, string | null>()
  const cachedBackingEntriesByName = new Map<string, Entries>()
  let timer: ReturnType<typeof setTimeout> | null = null

  const readBackingEntries = (name: string): Entries => {
    const raw = backing.getItem(name)
    if (lastBackingTextByName.has(name) && raw === lastBackingTextByName.get(name)) {
      return cachedBackingEntriesByName.get(name) ?? {}
    }
    const entries = entriesOf(parse(raw), field)
    lastBackingTextByName.set(name, raw)
    cachedBackingEntriesByName.set(name, entries)
    return entries
  }

  const writeValue = (name: string, value: StorageValue<S>) => {
    const stateRecord = value.state as Readonly<Record<string, unknown>>
    const rawMine = stateRecord[field]
    const mine: Entries = typeof rawMine === "object" && rawMine !== null ? (rawMine as Entries) : {}
    const written = writtenByName.get(name) ?? {}

    const dirtyIds: Array<string> = []
    for (const threadId of Object.keys(mine)) {
      if (owns(threadId) && written[threadId] !== mine[threadId]) dirtyIds.push(threadId)
    }
    for (const threadId of Object.keys(written)) {
      if (!(threadId in mine) && owns(threadId)) dirtyIds.push(threadId)
    }

    if (dirtyIds.length === 0) {
      writtenByName.set(name, mine)
      return
    }

    const merged: Record<string, unknown> = { ...readBackingEntries(name) }
    let changed = false
    for (const threadId of dirtyIds) {
      if (same(written[threadId], mine[threadId])) continue
      changed = true
      if (threadId in mine) merged[threadId] = mine[threadId]
      else delete merged[threadId]
    }
    if (changed) {
      const serialized = JSON.stringify({ ...value, state: { ...stateRecord, [field]: merged } })
      backing.setItem(name, serialized)
      lastBackingTextByName.set(name, serialized)
      cachedBackingEntriesByName.set(name, merged)
    }
    writtenByName.set(name, mine)
  }

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const entries = [...pending]
    pending.clear()
    for (const [name, value] of entries) {
      try {
        if (value === null) {
          backing.removeItem(name)
          writtenByName.delete(name)
          lastBackingTextByName.delete(name)
          cachedBackingEntriesByName.delete(name)
        } else {
          writeValue(name, value)
        }
      } catch {
        continue
      }
    }
  }

  const schedule = () => {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(flush, delayMs)
  }

  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flush)
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flush()
      })
    }
  }

  return {
    flush,
    getItem: (name) => {
      if (pending.has(name)) return pending.get(name) ?? null
      const raw = backing.getItem(name)
      const parsed = parse(raw)
      const entries = entriesOf(parsed, field)
      lastBackingTextByName.set(name, raw)
      cachedBackingEntriesByName.set(name, entries)
      writtenByName.set(name, entries)
      return parsed === null ? null : (parsed as unknown as StorageValue<S>)
    },
    setItem: (name, value) => {
      pending.set(name, value)
      schedule()
    },
    removeItem: (name) => {
      pending.set(name, null)
      schedule()
    },
  }
}

export const debouncedStateStorage = (
  backing: Storage,
  delayMs = 250,
): StateStorage & { readonly flush: () => void } => {
  const pending = new Map<string, string | null>()
  let timer: ReturnType<typeof setTimeout> | null = null

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const entries = [...pending]
    pending.clear()
    for (const [name, value] of entries) {
      try {
        if (value === null) backing.removeItem(name)
        else backing.setItem(name, value)
      } catch {
        continue
      }
    }
  }

  const schedule = () => {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(flush, delayMs)
  }

  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flush)
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flush()
      })
    }
  }

  return {
    flush,
    getItem: (name) => (pending.has(name) ? (pending.get(name) ?? null) : backing.getItem(name)),
    setItem: (name, value) => {
      pending.set(name, value)
      schedule()
    },
    removeItem: (name) => {
      pending.set(name, null)
      schedule()
    },
  }
}
