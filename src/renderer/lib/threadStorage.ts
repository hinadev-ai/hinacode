import type { StateStorage } from "zustand/middleware"

type Entries = Readonly<Record<string, unknown>>

interface Persisted {
  readonly state: Readonly<Record<string, unknown>>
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

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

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
  return {
    getItem: (name) => {
      const text = backing.getItem(name)
      written = entriesOf(parse(text), field)
      return text
    },
    setItem: (name, value) => {
      if (value === lastValue) return
      lastValue = value
      const next = parse(value)
      if (next === null) return backing.setItem(name, value)
      const mine = entriesOf(next, field)
      const merged: Record<string, unknown> = { ...entriesOf(parse(backing.getItem(name)), field) }
      for (const threadId of new Set([...Object.keys(written), ...Object.keys(mine)])) {
        if (!owns(threadId) || same(written[threadId], mine[threadId])) continue
        if (threadId in mine) merged[threadId] = mine[threadId]
        else delete merged[threadId]
      }
      written = mine
      backing.setItem(name, JSON.stringify({ ...next, state: { ...next.state, [field]: merged } }))
    },
    removeItem: (name) => backing.removeItem(name),
  }
}
