import type { SheetContent, SheetWorkbook } from "../../../shared/artifact.ts"
import { type ChangedCell, diffCells, mergeWorkbooks, workbookSignature } from "@hinacode/artifacts/sheet-model"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise, type EnvironmentId } from "../../lib/rpc.ts"

const SAVE_DELAY_MS = 500
const MERGE_ATTEMPTS = 5
const SETTLE_POLL_MS = 20
const SETTLE_LIMIT_MS = 10_000
const SETTLE_LIMIT_ON_LEAVING_MS = 1500

export type SheetSaveStatus =
  | { readonly type: "saved" }
  | { readonly type: "dirty" }
  | { readonly type: "saving" }
  | { readonly type: "conflict" }
  | { readonly type: "failed"; readonly message: string }

export type SheetSync = ReturnType<typeof createSheetSync>

type SheetGrid = {
  readonly onRemote: (workbook: SheetWorkbook, agentChanges: ReadonlyArray<ChangedCell>) => void
  readonly isSettled: () => boolean
}

type Draft = {
  workbook: SheetWorkbook
  baseWorkbook: SheetWorkbook
  revision: number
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
  let lastUserEdit = edits
  let leaving = 0
  let left = Promise.withResolvers<void>()
  let draining = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let queue: Promise<unknown> = Promise.resolve()
  let grid: SheetGrid | null = null

  const enqueue = <A>(operation: () => Promise<A>) => {
    const next = queue.then(operation)
    queue = next.catch(() => undefined)
    return next
  }

  let handedOff: Draft | undefined

  const updateHandedOff = () => {
    if (handedOff !== undefined) Object.assign(handedOff, { workbook: currentWorkbook, baseWorkbook, revision: base })
  }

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
      baseWorkbook = initial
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
    updateHandedOff()
    if ((!closed || draining) && grid !== null) {
      applying = true
      try {
        grid.onRemote(merged, agentChanges)
      } finally {
        applying = false
      }
    }
  }

  const isSettled = () => grid === null || grid.isSettled()

  const untilSettled = async (limit: number, isInterrupted = () => false) => {
    const deadline = performance.now() + limit
    while (!isSettled() && performance.now() < deadline && !isInterrupted()) {
      await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS))
    }
  }

  const schedule = () => {
    clearTimeout(timer)
    if (!closed) timer = setTimeout(() => void save(), SAVE_DELAY_MS)
  }

  const push = async (waitToSettle: () => Promise<void>): Promise<number | null> => {
    clearTimeout(timer)
    timer = undefined
    for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt += 1) {
      await waitToSettle()
      if (edits === savedEdits) return base
      if (!isSettled() && lastUserEdit <= savedEdits) {
        schedule()
        return base
      }
      if (workbookSignature(currentWorkbook) === workbookSignature(baseWorkbook)) {
        settle()
        onStatus({ type: "saved" })
        return base
      }
      const edit = edits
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
          updateHandedOff()
          if (edits === savedEdits) settle()
          onStatus({ type: edits === savedEdits ? "saved" : "dirty" })
          return base
      }
    }
    return null
  }

  const save = () =>
    enqueue(() => push(() => Promise.race([untilSettled(SETTLE_LIMIT_MS, () => leaving > 0), left.promise])))

  const saveOnLeaving = async () => {
    leaving += 1
    left.resolve()
    left = Promise.withResolvers()
    try {
      return await enqueue(async () => {
        await push(async () => {})
        return push(() => untilSettled(SETTLE_LIMIT_ON_LEAVING_MS))
      })
    } finally {
      leaving -= 1
    }
  }

  const take = (workbook: SheetWorkbook, byUser: boolean) => {
    const signature = workbookSignature(workbook)
    if (applying || signature === seen) return
    seen = signature
    currentWorkbook = workbook
    edits += 1
    if (byUser) lastUserEdit = edits
    onStatus({ type: "dirty" })
    schedule()
  }

  const catchUp = ({ always = false, highlight = true } = {}) =>
    enqueue(async () => {
      if (closed || (!always && latest <= base)) return
      const current = await callPromise("artifacts.readSheet", { id }, { environment }).catch(() => null)
      if (current !== null && current.revision > base) applyRemote(current, highlight)
    })

  return {
    current: () => currentWorkbook,
    isApplying: () => applying,
    attach: (next: SheetGrid) => {
      grid = next
    },
    detach: (left: SheetGrid) => {
      if (grid === left) grid = null
    },
    changed: (workbook: SheetWorkbook, byUser: boolean) => {
      if (!closed) take(workbook, byUser)
    },
    drained: (workbook: SheetWorkbook) => {
      if (!draining) return
      take(workbook, false)
      updateHandedOff()
    },
    settled: () => untilSettled(SETTLE_LIMIT_MS),
    published: (revision?: number) => {
      if (revision === undefined) return void catchUp({ always: true })
      latest = Math.max(latest, revision)
      void catchUp()
    },
    save,
    saveOnLeaving,
    open: () => {
      closed = false
      draining = false
      if (edits !== savedEdits) void save()
      void catchUp({ always: true, highlight: false })
    },
    close: () => {
      clearTimeout(timer)
      closed = true
      if (edits === savedEdits && isSettled()) return Promise.resolve()
      draining = true
      const saved = saveOnLeaving()
      if (edits !== savedEdits) {
        handedOff = { workbook: currentWorkbook, baseWorkbook, revision: base, saved }
        unsavedSheets.set(key, handedOff)
      }
      return saved.then((revision) => {
        if (!closed) return
        draining = false
        if (revision !== null && lastUserEdit <= savedEdits) settle()
      })
    },
  }
}
