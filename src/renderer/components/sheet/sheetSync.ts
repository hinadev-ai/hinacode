import type { SheetContent, SheetWorkbook } from "../../../shared/artifact.ts"
import { type ChangedCell, diffCells, mergeWorkbooks, workbookSignature } from "@hinacode/artifacts/sheet-model"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise, type EnvironmentId } from "../../lib/rpc.ts"

const SAVE_DELAY_MS = 500
const MERGE_ATTEMPTS = 5

export type SheetSaveStatus =
  | { readonly type: "saved" }
  | { readonly type: "dirty" }
  | { readonly type: "saving" }
  | { readonly type: "conflict" }
  | { readonly type: "failed"; readonly message: string }

export type SheetSync = ReturnType<typeof createSheetSync>

type SheetGrid = {
  readonly onRemote: (workbook: SheetWorkbook, agentChanges: ReadonlyArray<ChangedCell>) => void
  readonly labelResults: (workbook: SheetWorkbook, calculating: boolean) => SheetWorkbook
  readonly onLabelled: () => void
}

type Draft = {
  readonly workbook: SheetWorkbook
  readonly baseWorkbook: SheetWorkbook
  readonly revision: number
  readonly saved: Promise<number | null>
}

const unsavedSheets = new Map<string, Draft>()

export function createSheetSync(options: {
  readonly id: string
  readonly environment: EnvironmentId
  readonly loaded: SheetContent
  readonly onStatus: (status: SheetSaveStatus) => void
}) {
  const { id, environment, onStatus } = options
  const key = JSON.stringify([environment, id])
  const restored = unsavedSheets.get(key)
  const initial = restored?.workbook ?? options.loaded.workbook
  let baseWorkbook = restored?.baseWorkbook ?? options.loaded.workbook
  let currentWorkbook = initial
  let base = restored?.revision ?? options.loaded.revision
  let latest = Math.max(base, options.loaded.revision)
  let seen = workbookSignature(initial)
  let closed = false
  let applying = false
  let edits = restored === undefined ? 0 : 1
  let savedEdits = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let queue: Promise<unknown> = Promise.resolve()
  let outdated = false
  let labelled = initial
  let grid: SheetGrid | undefined

  const enqueue = <A>(operation: () => Promise<A>) => {
    const next = queue.then(operation)
    queue = next.catch(() => undefined)
    return next
  }

  const label = () => {
    if (grid === undefined || (labelled === currentWorkbook && !outdated)) return
    currentWorkbook = grid.labelResults(currentWorkbook, outdated)
    labelled = currentWorkbook
    seen = workbookSignature(currentWorkbook)
    outdated = false
    if (!closed) grid.onLabelled()
  }

  let handedOff: Draft | undefined

  const settle = () => {
    savedEdits = edits
    const pending = unsavedSheets.get(key)
    if (pending === restored || pending === handedOff) unsavedSheets.delete(key)
  }

  if (restored !== undefined) {
    const coveredEdits = edits
    void enqueue(async () => {
      const revision = await restored.saved
      if (revision === null) return
      savedEdits = Math.max(savedEdits, coveredEdits)
      latest = Math.max(latest, revision)
      if (edits === savedEdits) settle()
    })
  }

  const applyRemote = (content: SheetContent, highlight = true) => {
    const agentChanges = highlight ? diffCells(baseWorkbook, content.workbook) : []
    const merged = mergeWorkbooks(baseWorkbook, content.workbook, currentWorkbook)
    baseWorkbook = content.workbook
    currentWorkbook = merged
    base = content.revision
    latest = Math.max(latest, content.revision)
    seen = workbookSignature(merged)
    labelled = merged
    outdated = true
    if (!closed && grid !== undefined) {
      applying = true
      try {
        grid.onRemote(merged, agentChanges)
      } finally {
        applying = false
      }
    }
  }

  const save = () =>
    enqueue(async (): Promise<number | null> => {
      clearTimeout(timer)
      timer = undefined
      for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt += 1) {
        if (edits === savedEdits) return base
        const edit = edits
        label()
        const payload = currentWorkbook
        onStatus({ type: "saving" })
        const outcome = await callPromise(
          "artifacts.saveSheet",
          { id, baseRevision: base, workbook: payload },
          { environment },
        ).catch((cause: unknown) => ({ type: "failed" as const, message: errorMessage(cause) }))
        switch (outcome.type) {
          case "failed":
            onStatus(outcome)
            return null
          case "conflict":
            onStatus({ type: "conflict" })
            applyRemote(outcome)
            continue
          case "saved":
            base = outcome.revision
            latest = Math.max(latest, base)
            baseWorkbook = payload
            savedEdits = edit
            if (edits === savedEdits) settle()
            onStatus({ type: edits === savedEdits ? "saved" : "dirty" })
            return base
        }
      }
      return null
    })

  const catchUp = ({ always = false, highlight = true } = {}) =>
    enqueue(async () => {
      if (closed || (!always && latest <= base)) return
      const current = await callPromise("artifacts.readSheet", { id }, { environment }).catch(() => null)
      if (current !== null && current.revision > base) applyRemote(current, highlight)
    })

  return {
    current: () => currentWorkbook,
    isApplying: () => applying,
    honest: () =>
      grid !== undefined && (outdated || edits !== savedEdits)
        ? grid.labelResults(currentWorkbook, outdated)
        : labelled,
    isStale: (tabId: string, address: string) =>
      labelled.tabs.find((tab) => tab.id === tabId)?.cells[address]?.stale === true,
    attach: (next: SheetGrid) => {
      grid = next
    },
    changed: (workbook: SheetWorkbook, calculating: boolean) => {
      if (closed || applying) return
      const signature = workbookSignature(workbook)
      if (signature === seen) {
        if (calculating || !outdated) return
        outdated = false
        currentWorkbook = workbook
        return label()
      }
      outdated = calculating
      seen = signature
      currentWorkbook = workbook
      edits += 1
      onStatus({ type: "dirty" })
      clearTimeout(timer)
      timer = setTimeout(() => void save(), SAVE_DELAY_MS)
    },
    published: (revision?: number) => {
      if (revision === undefined) return void catchUp({ always: true })
      latest = Math.max(latest, revision)
      void catchUp()
    },
    save,
    open: () => {
      closed = false
      if (edits !== savedEdits) void save()
      void catchUp({ always: true, highlight: false })
    },
    close: () => {
      clearTimeout(timer)
      closed = true
      if (edits === savedEdits) return
      label()
      handedOff = { workbook: currentWorkbook, baseWorkbook, revision: base, saved: save() }
      unsavedSheets.set(key, handedOff)
    },
  }
}
