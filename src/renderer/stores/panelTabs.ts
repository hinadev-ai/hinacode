import { Option, Schema } from "effect"
import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import { windowRole } from "../lib/windowEntry.ts"
import { storedThreadEntry, threadPartitionedStorage } from "../lib/threadStorage.ts"
import { ownsThread } from "./threadWindows.ts"
import { isWithin } from "./explorer.ts"
import type { SidePanelViewId } from "./ui.ts"

export const TabMode = Schema.Literals(["preview", "kept"])
export type TabMode = typeof TabMode.Type

export const FileSurface = Schema.Struct({
  kind: Schema.Literal("file"),
  id: Schema.String,
  mode: TabMode,
  root: Schema.String,
  path: Schema.String,
  view: Schema.Literals(["rendered", "source"]),
  revealLine: Schema.NullOr(Schema.Number),
})
export type FileSurface = typeof FileSurface.Type

export const PullRequestSurface = Schema.Struct({
  kind: Schema.Literal("pull-request"),
  id: Schema.String,
  mode: TabMode,
  url: Schema.String,
})
export type PullRequestSurface = typeof PullRequestSurface.Type

export const PanelSurface = Schema.Union([FileSurface, PullRequestSurface])
export type PanelSurface = typeof PanelSurface.Type
export type SurfaceKind = PanelSurface["kind"]

type SurfaceOf<K extends SurfaceKind> = Extract<PanelSurface, { kind: K }>

export const surfaceHosts: Readonly<Record<SurfaceKind, SidePanelViewId>> = {
  file: "files",
  "pull-request": "pullRequests",
}

const reopened: { readonly [K in SurfaceKind]: (open: SurfaceOf<K>, incoming: SurfaceOf<K>) => SurfaceOf<K> } = {
  file: (open, incoming) => ({ ...open, revealLine: incoming.revealLine ?? open.revealLine }),
  "pull-request": (open) => open,
}

const forgetReveal: { readonly [K in SurfaceKind]: (surface: SurfaceOf<K>) => SurfaceOf<K> } = {
  file: (surface) => ({ ...surface, revealLine: null }),
  "pull-request": (surface) => surface,
}

const reopenedOf = <S extends PanelSurface>(surface: S) =>
  reopened[surface.kind] as unknown as (open: S, incoming: S) => S

const forgetRevealOf = <S extends PanelSurface>(surface: S) =>
  forgetReveal[surface.kind] as unknown as (surface: S) => S

const applyReopened = (open: PanelSurface, incoming: PanelSurface): PanelSurface =>
  open.kind === incoming.kind ? reopenedOf(open)(open, incoming as typeof open) : incoming

const withoutReveal = (surface: PanelSurface): PanelSurface => forgetRevealOf(surface)(surface)

export const pullRequestSurface = (url: string): PullRequestSurface => ({
  kind: "pull-request",
  id: `pull-request:${url}`,
  mode: "kept",
  url,
})

export const fileSurfaceId = (root: string, path: string) => `file:${JSON.stringify([root, path])}`

export const fileSurface = (file: {
  readonly root: string
  readonly path: string
  readonly mode: TabMode
  readonly line?: number | undefined
}): FileSurface => ({
  kind: "file",
  id: fileSurfaceId(file.root, file.path),
  mode: file.mode,
  root: file.root,
  path: file.path,
  view: "rendered",
  revealLine: file.line ?? null,
})

export interface ThreadTabs {
  readonly tabs: ReadonlyArray<PanelSurface>
  readonly selected: Readonly<Partial<Record<SidePanelViewId, string>>>
  readonly closed: ReadonlyArray<PanelSurface>
}

export const NO_TABS: ThreadTabs = { tabs: [], selected: {}, closed: [] }

export const CLOSED_KEPT = 20

const hostOf = (surface: PanelSurface) => surfaceHosts[surface.kind]

export const shownSurface = (tabs: ThreadTabs, host: SidePanelViewId) => {
  const id = tabs.selected[host]
  return id === undefined ? undefined : tabs.tabs.find((surface) => surface.id === id)
}

const deselect = (selected: ThreadTabs["selected"], ids: ReadonlySet<string>) =>
  Object.fromEntries(Object.entries(selected).filter(([, id]) => id !== undefined && !ids.has(id)))

export const select = (tabs: ThreadTabs, id: string): ThreadTabs => {
  const surface = tabs.tabs.find((each) => each.id === id)
  if (surface === undefined) return tabs
  return { ...tabs, selected: { ...tabs.selected, [hostOf(surface)]: id } }
}

export const open = (tabs: ThreadTabs, surface: PanelSurface): ThreadTabs => {
  const index = tabs.tabs.findIndex((each) => each.id === surface.id)
  if (index !== -1) {
    const current = tabs.tabs[index]!
    const mode: TabMode = current.mode === "kept" || surface.mode === "kept" ? "kept" : "preview"
    const next = { ...applyReopened(current, surface), mode }
    return select({ ...tabs, tabs: tabs.tabs.with(index, next) }, surface.id)
  }
  const previewIndex = surface.mode === "preview" ? tabs.tabs.findIndex((each) => each.mode === "preview") : -1
  if (previewIndex === -1) return select({ ...tabs, tabs: [...tabs.tabs, surface] }, surface.id)
  const replaced = tabs.tabs[previewIndex]!.id
  return select(
    {
      ...tabs,
      tabs: tabs.tabs.with(previewIndex, surface),
      selected: deselect(tabs.selected, new Set([replaced])),
    },
    surface.id,
  )
}

export const keep = (tabs: ThreadTabs, id: string): ThreadTabs => ({
  ...tabs,
  tabs: tabs.tabs.map((surface) =>
    surface.id === id && surface.mode === "preview" ? { ...surface, mode: "kept" } : surface,
  ),
})

const nearestOfHost = (
  tabs: ReadonlyArray<PanelSurface>,
  from: number,
  host: SidePanelViewId,
  closing: ReadonlySet<string>,
) => {
  const fits = (surface: PanelSurface | undefined) =>
    surface !== undefined && !closing.has(surface.id) && hostOf(surface) === host
  for (let index = from + 1; index < tabs.length; index++) if (fits(tabs[index])) return tabs[index]!.id
  for (let index = from - 1; index >= 0; index--) if (fits(tabs[index])) return tabs[index]!.id
  return undefined
}

const remove = (tabs: ThreadTabs, ids: Iterable<string>, remember: boolean): ThreadTabs => {
  const closing = new Set(ids)
  const leaving = tabs.tabs.filter((surface) => closing.has(surface.id))
  if (leaving.length === 0) return tabs
  const selected: Partial<Record<SidePanelViewId, string>> = {}
  for (const [host, id] of Object.entries(tabs.selected) as Array<[SidePanelViewId, string | undefined]>) {
    if (id === undefined) continue
    if (!closing.has(id)) selected[host] = id
    else {
      const next = nearestOfHost(
        tabs.tabs,
        tabs.tabs.findIndex((surface) => surface.id === id),
        host,
        closing,
      )
      if (next !== undefined) selected[host] = next
    }
  }
  const closed = remember
    ? [...tabs.closed.filter((surface) => !closing.has(surface.id)), ...leaving.map(withoutReveal)].slice(-CLOSED_KEPT)
    : tabs.closed
  return { tabs: tabs.tabs.filter((surface) => !closing.has(surface.id)), selected, closed }
}

export const close = (tabs: ThreadTabs, ids: Iterable<string>): ThreadTabs => remove(tabs, ids, true)

export const closeOthers = (tabs: ThreadTabs, id: string): ThreadTabs =>
  select(
    close(
      tabs,
      tabs.tabs.filter((surface) => surface.id !== id).map((surface) => surface.id),
    ),
    id,
  )

export const closeToRight = (tabs: ThreadTabs, id: string): ThreadTabs => {
  const index = tabs.tabs.findIndex((surface) => surface.id === id)
  if (index === -1) return tabs
  return close(
    tabs,
    tabs.tabs.slice(index + 1).map((surface) => surface.id),
  )
}

export const closeAll = (tabs: ThreadTabs): ThreadTabs =>
  close(
    tabs,
    tabs.tabs.map((surface) => surface.id),
  )

export const reopen = (tabs: ThreadTabs): { readonly tabs: ThreadTabs; readonly reopened: PanelSurface | null } => {
  const last = tabs.closed.at(-1)
  if (last === undefined) return { tabs, reopened: null }
  const surface = { ...last, mode: "kept" as const }
  return { tabs: open({ ...tabs, closed: tabs.closed.slice(0, -1) }, surface), reopened: surface }
}

export const update = (tabs: ThreadTabs, id: string, change: (surface: PanelSurface) => PanelSurface): ThreadTabs => ({
  ...tabs,
  tabs: tabs.tabs.map((surface) => (surface.id === id ? change(surface) : surface)),
})

const movedFile = (surface: PanelSurface, root: string, from: string, to: string): PanelSurface => {
  if (surface.kind !== "file" || surface.root !== root || !isWithin(surface.path, from)) return surface
  const path = to + surface.path.slice(from.length)
  return { ...surface, path, id: fileSurfaceId(root, path) }
}

export const retargetFiles = (tabs: ThreadTabs, root: string, from: string, to: string): ThreadTabs => {
  const renamed = new Map<string, string>()
  const moved = tabs.tabs.map((surface) => {
    const next = movedFile(surface, root, from, to)
    if (next !== surface) renamed.set(surface.id, next.id)
    return next
  })
  const closed = tabs.closed.map((surface) => movedFile(surface, root, from, to))
  if (renamed.size === 0 && closed.every((surface, index) => surface === tabs.closed[index])) return tabs
  return {
    tabs: moved.filter((surface, index) => moved.findIndex((each) => each.id === surface.id) === index),
    selected: Object.fromEntries(
      Object.entries(tabs.selected).map(([host, id]) => [host, id === undefined ? id : (renamed.get(id) ?? id)]),
    ),
    closed,
  }
}

export const forgetFiles = (tabs: ThreadTabs, root: string, path: string): ThreadTabs => {
  const gone = (surface: PanelSurface) =>
    surface.kind === "file" && surface.root === root && isWithin(surface.path, path)
  const removed = remove(
    tabs,
    tabs.tabs.filter(gone).map((surface) => surface.id),
    false,
  )
  return { ...removed, closed: removed.closed.filter((surface) => !gone(surface)) }
}

export const adjacent = (tabs: ThreadTabs, id: string | undefined, step: 1 | -1) => {
  if (tabs.tabs.length === 0) return undefined
  const index = tabs.tabs.findIndex((surface) => surface.id === id)
  if (index === -1) return tabs.tabs.at(step === 1 ? 0 : -1)
  return tabs.tabs.at((index + step) % tabs.tabs.length)
}

const decodeSurface = Schema.decodeUnknownOption(PanelSurface)

const decodeSurfaces = (value: unknown): Array<PanelSurface> => {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.flatMap((each) => {
    const surface = Option.getOrUndefined(decodeSurface(each))
    if (surface === undefined || seen.has(surface.id)) return []
    seen.add(surface.id)
    return [withoutReveal(surface)]
  })
}

export const normalizeThreadTabs = (value: unknown): ThreadTabs => {
  if (typeof value !== "object" || value === null) return NO_TABS
  const stored = value as Record<string, unknown>
  const decoded = decodeSurfaces(stored["tabs"])
  const rawSelected = typeof stored["selected"] === "object" && stored["selected"] !== null ? stored["selected"] : {}
  const selected: Partial<Record<SidePanelViewId, string>> = {}
  for (const surface of decoded) {
    const host = hostOf(surface)
    const stored = (rawSelected as Record<string, unknown>)[host]
    if (selected[host] === undefined || surface.id === stored) selected[host] = surface.id
  }
  const selectedIds = new Set(Object.values(selected))
  const preview =
    decoded.find((surface) => surface.mode === "preview" && selectedIds.has(surface.id)) ??
    decoded.find((surface) => surface.mode === "preview")
  const tabs = decoded.map((surface) =>
    surface.mode === "preview" && surface !== preview ? { ...surface, mode: "kept" as const } : surface,
  )
  return { tabs, selected, closed: decodeSurfaces(stored["closed"]).slice(-CLOSED_KEPT) }
}

export const normalizeThreads = (value: unknown): Readonly<Record<string, ThreadTabs>> => {
  if (typeof value !== "object" || value === null) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([threadId, stored]) => {
      const tabs = normalizeThreadTabs(stored)
      return tabs.tabs.length === 0 && tabs.closed.length === 0 ? [] : [[threadId, tabs]]
    }),
  )
}

export interface CloseRequest {
  readonly threadId: string
  readonly ids: ReadonlyArray<string>
  readonly fromPanel: boolean
}

interface PanelTabsState {
  readonly threads: Readonly<Record<string, ThreadTabs>>
  readonly closeRequest: CloseRequest | null
  readonly open: (threadId: string, surface: PanelSurface) => void
  readonly keep: (threadId: string, id: string) => void
  readonly keepEverywhere: (id: string) => void
  readonly select: (threadId: string, id: string) => void
  readonly close: (threadId: string, ids: ReadonlyArray<string>) => void
  readonly closeOthers: (threadId: string, id: string) => void
  readonly closeToRight: (threadId: string, id: string) => void
  readonly closeAll: (threadId: string) => void
  readonly reopen: (threadId: string) => PanelSurface | null
  readonly update: (threadId: string, id: string, change: (surface: PanelSurface) => PanelSurface) => void
  readonly retargetFiles: (root: string, from: string, to: string) => void
  readonly forgetFiles: (root: string, path: string) => void
  readonly setCloseRequest: (request: CloseRequest | null) => void
}

export const selectThreadTabs = (threadId: string) => (state: Pick<PanelTabsState, "threads">) =>
  state.threads[threadId] ?? NO_TABS

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }

const STORAGE_KEY = "hinacode.panelTabs"

export const usePanelTabs = create<PanelTabsState>()(
  persist(
    (set, get) => {
      const change = (threadId: string, next: (tabs: ThreadTabs) => ThreadTabs) =>
        set((state) => ({ threads: { ...state.threads, [threadId]: next(selectThreadTabs(threadId)(state)) } }))
      const changeEvery = (next: (tabs: ThreadTabs) => ThreadTabs) =>
        set((state) => ({
          threads: Object.fromEntries(Object.entries(state.threads).map(([threadId, tabs]) => [threadId, next(tabs)])),
        }))

      return {
        threads: {},
        closeRequest: null,
        open: (threadId, surface) => change(threadId, (tabs) => open(tabs, surface)),
        keep: (threadId, id) => change(threadId, (tabs) => keep(tabs, id)),
        keepEverywhere: (id) => changeEvery((tabs) => keep(tabs, id)),
        select: (threadId, id) => change(threadId, (tabs) => select(tabs, id)),
        close: (threadId, ids) => change(threadId, (tabs) => close(tabs, ids)),
        closeOthers: (threadId, id) => change(threadId, (tabs) => closeOthers(tabs, id)),
        closeToRight: (threadId, id) => change(threadId, (tabs) => closeToRight(tabs, id)),
        closeAll: (threadId) => change(threadId, closeAll),
        reopen: (threadId) => {
          const result = reopen(selectThreadTabs(threadId)(get()))
          change(threadId, () => result.tabs)
          return result.reopened
        },
        update: (threadId, id, next) => change(threadId, (tabs) => update(tabs, id, next)),
        retargetFiles: (root, from, to) => changeEvery((tabs) => retargetFiles(tabs, root, from, to)),
        forgetFiles: (root, path) => changeEvery((tabs) => forgetFiles(tabs, root, path)),
        setCloseRequest: (closeRequest) => set({ closeRequest }),
      }
    },
    {
      name: STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        windowRole.kind === "pullRequest"
          ? notStored
          : threadPartitionedStorage(window.localStorage, "threads", ownsThread),
      ),
      partialize: (state) => ({ threads: state.threads }),
      migrate: () => ({ threads: {} }),
      merge: (persisted, current) => ({
        ...current,
        threads: normalizeThreads((persisted as { threads?: unknown } | undefined)?.threads),
      }),
    },
  ),
)

export const reloadThreadTabs = (threadId: string) => {
  const stored = normalizeThreads({
    [threadId]: storedThreadEntry(window.localStorage, STORAGE_KEY, "threads", threadId),
  })
  usePanelTabs.setState((state) => ({ threads: { ...state.threads, [threadId]: stored[threadId] ?? NO_TABS } }))
}
