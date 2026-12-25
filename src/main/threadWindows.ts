import { Option, Schema } from "effect"

const Bounds = Schema.Struct({ x: Schema.Number, y: Schema.Number, width: Schema.Number, height: Schema.Number })
export type Bounds = typeof Bounds.Type

const SavedThreadWindows = Schema.Array(Schema.Struct({ threadId: Schema.String, bounds: Schema.NullOr(Bounds) }))
export type SavedThreadWindow = (typeof SavedThreadWindows.Type)[number]

const decodeSaved = Schema.decodeUnknownOption(Schema.fromJsonString(SavedThreadWindows))

export const parseSavedThreadWindows = (text: string): ReadonlyArray<SavedThreadWindow> =>
  Option.getOrElse(decodeSaved(text), () => [])

interface ThreadWindow {
  isDestroyed(): boolean
  getNormalBounds(): Bounds
  close(): void
  on(event: "closed", listener: () => void): unknown
}

export const threadWindows = <W extends ThreadWindow>({
  open,
  focus,
  save,
  announce,
}: {
  open: (threadId: string, bounds: Bounds | null) => W
  focus: (window: W) => void
  save: (windows: ReadonlyArray<SavedThreadWindow>) => void
  announce: (threadIds: ReadonlyArray<string>) => void
}) => {
  const windows = new Map<string, W>()
  let quitting = false

  const saveAll = () => save([...windows].map(([threadId, window]) => ({ threadId, bounds: window.getNormalBounds() })))

  const changed = () => {
    saveAll()
    announce([...windows.keys()])
  }

  const openWindow = (threadId: string, bounds: Bounds | null = null) => {
    const existing = windows.get(threadId)
    if (existing && !existing.isDestroyed()) {
      focus(existing)
      return
    }
    const window = open(threadId, bounds)
    windows.set(threadId, window)
    window.on("closed", () => {
      if (windows.get(threadId) === window) windows.delete(threadId)
      if (!quitting) changed()
    })
    changed()
  }

  return {
    open: openWindow,
    close: (threadId: string) => windows.get(threadId)?.close(),
    get: (threadId: string) => windows.get(threadId),
    threadIds: () => [...windows.keys()],
    restore: (saved: ReadonlyArray<SavedThreadWindow>) => {
      for (const { threadId, bounds } of saved) openWindow(threadId, bounds)
    },
    quit: () => {
      if (quitting) return
      saveAll()
      quitting = true
    },
  }
}
