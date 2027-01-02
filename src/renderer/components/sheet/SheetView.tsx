import { useAtomValue } from "@effect/atom-react"
import {
  type ChangedCell,
  diffCells,
  formatRange,
  keepLayoutInRange,
  parseAddress,
  parseRange,
  sameCell,
} from "@hinacode/artifacts/sheet-model"
import {
  BooleanNumber,
  BorderStyleTypes,
  BorderType,
  createUniver,
  type FUniver,
  type ICellData,
  type IRange,
  CellValueType,
  ICommandService,
  IContextService,
  IUniverInstanceService,
  LifecycleService,
  mergeLocales,
  WrapStrategy,
} from "@univerjs/presets"
import {
  DISABLE_AUTO_FOCUS_KEY,
  type FWorkbook,
  type FWorksheet,
  ErrorType,
  SetActivateCellEditOperation,
  MarkDirtyRowAutoHeightOperation,
  SetRangeValuesMutation,
  SetWorksheetColWidthMutation,
  SetWorksheetRowHeightMutation,
  SetWorksheetRowIsAutoHeightMutation,
  SheetsSelectionsService,
  UniverSheetsCorePreset,
} from "@univerjs/preset-sheets-core"
import "@univerjs/preset-sheets-core/lib/index.css"
import "./sheet.css"
import { AsyncResult, Atom } from "effect/reactivity"
import { startTransition, use, useEffect, useRef, useState } from "react"
import type { Artifact, ArtifactComment, SheetContent, SheetTab, SheetWorkbook } from "../../../shared/artifact.ts"
import { useTheme } from "../../lib/appearance.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { saveBeforeLeaving } from "../../lib/pendingSaves.ts"
import { call, callPromise, type EnvironmentId, familyOf, onPushEvent } from "../../lib/rpc.ts"
import { useClientSettings } from "../../lib/settings.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { CommentsPane } from "../artifactComments/CommentsPane.tsx"
import { loadedFeedback, useFeedback, useFeedbackActions } from "../artifactComments/feedback.ts"
import { type AgentHighlights, createAgentHighlights } from "./agentHighlights.ts"
import { liveSheetKey, registerLiveSheet } from "./liveSheets.ts"
import { SheetFormatDock, type SheetFormatAction, type SheetSelectionFormat } from "./SheetFormatDock.tsx"
import { type SheetCellTarget, SheetFormulaBar } from "./SheetFormulaBar.tsx"
import { SheetTabBar, type SheetTabInfo } from "./SheetTabBar.tsx"
import { type CircularCells, trackSettling } from "./settling.ts"
import { createSheetSync, type SheetSaveStatus } from "./sheetSync.ts"
import { univerLocale } from "./univerLocale.ts"
import {
  fromUniverWorkbookData,
  replaceUniverCell,
  typedUniverCell,
  toUniverWorkbookData,
  univerFreeze,
  univerSize,
} from "./univerWorkbook.ts"

const sheetAtom = familyOf((environment: EnvironmentId, id: string) =>
  Atom.make(call("artifacts.readSheet", { id }, { environment })),
)

const NO_DETACHED: ReadonlySet<string> = new Set()

const EMPTY_FORMAT: SheetSelectionFormat = { isNumeric: false }

const MUTATION_COMMAND_PREFIX = /^sheet\.(command|mutation)\./
const IGNORED_COMMANDS = new Set([
  "sheet.operation.set-selections",
  "sheet.operation.set-worksheet-active",
  "sheet.operation.set-scroll",
  "sheet.operation.set-zoom-ratio",
  "sheet.mutation.set-selections",
])

const OWNS_FOCUS =
  "input, textarea, select, [contenteditable], [role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox'], [role='tree'], iframe, webview, canvas"

const isFocusOwnedOutside = (host: HTMLElement) => {
  const focused = document.activeElement
  return focused !== null && !host.contains(focused) && focused.closest(OWNS_FOCUS) !== null
}

const loadFailed = (message: string) => (
  <p role="alert" className="p-4 text-xs wrap-anywhere text-destructive">
    {m.sheet_load_failed({ message })}
  </p>
)

export function SheetView({ threadId, artifact }: { threadId: string; artifact: Artifact }) {
  const content = useAtomValue(sheetAtom(artifact.environmentId ?? null, artifact.id))
  return AsyncResult.builder(content)
    .onInitial(() => <p className="animate-reveal p-4 text-xs text-muted-foreground">{m.sheet_loading()}</p>)
    .onSuccess((loaded) => <SheetWorkspace threadId={threadId} artifact={artifact} loaded={loaded} />)
    .onError((error) => loadFailed(errorMessage(error)))
    .orElse(() => loadFailed(""))
}

type SheetSelection = {
  readonly rangeLabel: string
  readonly formulaValue: string
  readonly format: SheetSelectionFormat
  readonly frozenRows: number
}

type SheetUi = {
  readonly tabs: ReadonlyArray<SheetTabInfo>
  readonly activeTabId: string
  readonly selection: SheetSelection
}

const activeTabOf = (workbook: SheetWorkbook) =>
  workbook.tabs.find((tab) => tab.id === workbook.activeTab) ?? workbook.tabs[0]

const initialUiOf = (workbook: SheetWorkbook): SheetUi => {
  const active = activeTabOf(workbook)
  const cell = active?.cells["A1"]
  return {
    tabs: workbook.tabs.map(({ id, name }) => ({ id, name })),
    activeTabId: active?.id ?? "",
    selection: {
      rangeLabel: "A1",
      formulaValue: String(cell?.input ?? ""),
      format: { ...cell?.format, isNumeric: typeof cell?.input === "number" || typeof cell?.value === "number" },
      frozenRows: active?.frozenRows ?? 0,
    },
  }
}

const adjustDecimalPattern = (pattern: string | undefined, delta: 1 | -1): string => {
  const current = pattern && pattern !== "General" ? pattern : "#,##0"
  const match = /^(.*?)(\.(0+))?(%?)$/.exec(current)
  if (match === null) return delta > 0 ? "#,##0.0" : "#,##0"
  const [, base = "#,##0", , zeros = "", suffix = ""] = match
  const nextCount = Math.max(0, Math.min(6, zeros.length + delta))
  return nextCount === 0 ? `${base}${suffix}` : `${base}.${"0".repeat(nextCount)}${suffix}`
}

const activeRangeOf = (sheet: FWorksheet, selections: SheetsSelectionsService) => {
  const selected = selections.getCurrentSelections().find(({ primary }) => primary)?.range
  const endRow = Math.min(selected?.endRow ?? 0, sheet.getMaxRows() - 1)
  const endColumn = Math.min(selected?.endColumn ?? 0, sheet.getMaxColumns() - 1)
  const startRow = Math.min(selected?.startRow ?? 0, endRow)
  const startColumn = Math.min(selected?.startColumn ?? 0, endColumn)
  return sheet.getRange(startRow, startColumn, endRow - startRow + 1, endColumn - startColumn + 1)
}

const readRangeSelection = (
  sheet: FWorksheet | null | undefined,
  selections: SheetsSelectionsService,
): SheetSelection => {
  if (sheet === null || sheet === undefined) {
    return { rangeLabel: "A1", formulaValue: "", format: EMPTY_FORMAT, frozenRows: 0 }
  }
  const activeRange = activeRangeOf(sheet, selections)
  const rect = activeRange.getRange()
  const rangeLabel = formatRange({
    start: { row: rect.startRow, column: rect.startColumn },
    end: { row: rect.endRow, column: rect.endColumn },
  })
  const anchor = sheet.getRange(rect.startRow, rect.startColumn)
  const formula = anchor.getFormula()
  const value = anchor.getValue()
  const formulaValue = formula !== "" ? formula : value === null || value === undefined ? "" : String(value)
  const style = anchor.getCellStyleData()
  const number = anchor.getNumberFormat()
  const isNumeric = typeof value === "number" || (number !== "" && number !== "General" && number !== "@")
  const format: SheetSelectionFormat = {
    isNumeric,
    ...(style?.bl === 1 ? { bold: true } : {}),
    ...(style?.it === 1 ? { italic: true } : {}),
    ...(style?.ul?.s === 1 ? { underline: true } : {}),
    ...(style?.st?.s === 1 ? { strikethrough: true } : {}),
    ...(style?.cl?.rgb ? { color: style.cl.rgb } : {}),
    ...(style?.bg?.rgb ? { fill: style.bg.rgb } : {}),
    ...(style?.ht === 1
      ? { align: "left" }
      : style?.ht === 2
        ? { align: "center" }
        : style?.ht === 3
          ? { align: "right" }
          : {}),
    ...(number && number !== "General" ? { number } : {}),
    ...(typeof style?.fs === "number" && style.fs > 0 ? { fontSize: style.fs } : {}),
    ...(style?.tb === WrapStrategy.WRAP ? { wrap: "wrap" } : {}),
    ...(style?.bd && (style.bd.t || style.bd.r || style.bd.b || style.bd.l) ? { border: true } : {}),
  }
  const freeze = sheet.getFreeze()
  return { rangeLabel, formulaValue, format, frozenRows: freeze.ySplit }
}

const rowRange = (sheet: FWorksheet, row: number) => sheet.getRange(row, 0, 1, sheet.getMaxColumns()).getRange()
const columnRange = (sheet: FWorksheet, column: number) => sheet.getRange(0, column, sheet.getMaxRows(), 1).getRange()

const isDraggedShut = (pixels: number | undefined) => pixels !== undefined && Math.round(pixels) === 0

const resetSizes = (indices: ReadonlyArray<string | number>, kept: SheetTab["widths"], size: number) =>
  Object.fromEntries(indices.filter((index) => kept?.[index] === undefined).map((index) => [index, size]))

const changedSizes = (next: SheetTab["widths"] = {}, current: SheetTab["widths"] = {}) =>
  Object.fromEntries(Object.entries(next).filter(([index, size]) => current[index] !== size))

const syncLayout = (univerAPI: FUniver, sheet: FWorksheet, tab: SheetTab, current: SheetTab | undefined) => {
  // FIXME: the facade's layout methods add undo steps or move the selection, so run the mutations they wrap
  const run = (id: string, ranges: ReadonlyArray<IRange>, params: object = {}) => {
    if (ranges.length === 0) return
    univerAPI.syncExecuteCommand(id, {
      unitId: sheet.getWorkbook().getUnitId(),
      subUnitId: sheet.getSheetId(),
      ranges,
      ...params,
    })
  }
  const rowsIn = (rows: ReadonlyArray<number> = []) => rows.map((row) => rowRange(sheet, row))
  const columnsIn = (columns: ReadonlyArray<number> = []) => columns.map((column) => columnRange(sheet, column))

  // FIXME: Univer ignores the width of a hidden column, so show everything while sizes change
  run("sheet.mutation.set-row-visible", rowsIn(current?.hiddenRows))
  run("sheet.mutation.set-col-visible", columnsIn(current?.hiddenColumns))

  const worksheet = sheet.getSheet()
  const { defaultColumnWidth, defaultRowHeight } = worksheet.getConfig()
  const draggedShutColumns = (current?.hiddenColumns ?? []).filter((column) =>
    isDraggedShut(worksheet.getColumnManager().getColumn(column)?.w),
  )
  const colWidth = {
    ...resetSizes([...Object.keys(current?.widths ?? {}), ...draggedShutColumns], tab.widths, defaultColumnWidth),
    ...changedSizes(tab.widths, current?.widths),
  }
  const resizedColumns = columnsIn(Object.keys(colWidth).map(Number))
  run(SetWorksheetColWidthMutation.id, resizedColumns, { colWidth })

  const draggedShutRows = (current?.hiddenRows ?? []).filter((row) =>
    isDraggedShut(worksheet.getRowManager().getRow(row)?.h),
  )
  const released = resetSizes(
    [...Object.keys(current?.heights ?? {}), ...draggedShutRows],
    tab.heights,
    defaultRowHeight,
  )
  const pinned = changedSizes(tab.heights, current?.heights)
  const releasedRows = rowsIn(Object.keys(released).map(Number))
  const pinnedRows = rowsIn(Object.keys(pinned).map(Number))
  run(SetWorksheetRowHeightMutation.id, [...releasedRows, ...pinnedRows], { rowHeight: { ...released, ...pinned } })
  run(SetWorksheetRowIsAutoHeightMutation.id, releasedRows, { autoHeightInfo: BooleanNumber.TRUE })
  run(SetWorksheetRowIsAutoHeightMutation.id, pinnedRows, { autoHeightInfo: BooleanNumber.FALSE })
  run(MarkDirtyRowAutoHeightOperation.id, [...releasedRows, ...resizedColumns], { id: crypto.randomUUID() })

  run("sheet.mutation.set-row-hidden", rowsIn(tab.hiddenRows))
  run("sheet.mutation.set-col-hidden", columnsIn(tab.hiddenColumns))
}

const syncTabIntoUniver = (univerAPI: FUniver, sheet: FWorksheet, tab: SheetTab, current: SheetTab | undefined) => {
  if (sheet.getSheetName() !== tab.name) sheet.setName(tab.name)
  const { rowCount, columnCount } = univerSize(tab)
  if (sheet.getMaxRows() < rowCount) sheet.setRowCount(rowCount)
  if (sheet.getMaxColumns() < columnCount) sheet.setColumnCount(columnCount)

  const updates: Record<number, Record<number, ICellData>> = {}
  for (const address of new Set([...Object.keys(current?.cells ?? {}), ...Object.keys(tab.cells)])) {
    const coordinate = parseAddress(address)
    if (coordinate === null || sameCell(current?.cells[address], tab.cells[address])) continue
    const row = (updates[coordinate.row] ??= {})
    row[coordinate.column] = replaceUniverCell(tab.cells[address])
  }
  if (Object.keys(updates).length > 0) sheet.getRange(0, 0).setValues(updates)

  syncLayout(univerAPI, sheet, tab, current)
  const { xSplit, ySplit } = sheet.getFreeze()
  const freeze = univerFreeze(tab)
  if (xSplit !== freeze.xSplit || ySplit !== freeze.ySplit) sheet.setFreeze(freeze)
}

const readBook = (book: FWorkbook) =>
  fromUniverWorkbookData(
    book.save(),
    (sheetId, row, column) => book.getSheetBySheetId(sheetId)?.getRange(row, column).getFormula(),
    book.getActiveSheet()?.getSheetId(),
  )

const syncBookIntoUniver = (
  univerAPI: FUniver,
  book: FWorkbook,
  workbook: SheetWorkbook,
  agentChanges: ReadonlyArray<ChangedCell>,
  highlights: AgentHighlights,
) => {
  const currentTabs = new Map(readBook(book).tabs.map((tab) => [tab.id, tab]))
  const activeId = book.getActiveSheet()?.getSheetId()
  for (const [index, tab] of workbook.tabs.map(keepLayoutInRange).entries()) {
    const sheet =
      book.getSheetBySheetId(tab.id) ?? book.insertSheet(tab.name, { index, sheet: { id: tab.id, name: tab.name } })
    syncTabIntoUniver(univerAPI, sheet, tab, currentTabs.get(tab.id))
  }
  const kept = new Set(workbook.tabs.map((tab) => tab.id))
  for (const sheet of book.getSheets()) if (!kept.has(sheet.getSheetId())) book.deleteSheet(sheet)
  for (const [index, tab] of workbook.tabs.entries()) {
    const sheet = book.getSheetBySheetId(tab.id)
    if (sheet && book.getSheets()[index]?.getSheetId() !== tab.id) book.moveSheet(sheet, index)
  }
  const active = activeId === undefined ? null : book.getSheetBySheetId(activeId)
  if (active && book.getActiveSheet()?.getSheetId() !== activeId) book.setActiveSheet(active)

  highlights.add(agentChanges)
}

type SheetHandle = {
  readonly univerAPI: FUniver
  readonly book: FWorkbook
  readonly highlights: AgentHighlights
  readonly selections: SheetsSelectionsService
}

const readBookUi = (book: FWorkbook, selections: SheetsSelectionsService): SheetUi => {
  const sheet = book.getActiveSheet()
  return {
    tabs: book.getSheets().map((item) => ({ id: item.getSheetId(), name: item.getSheetName() })),
    activeTabId: sheet?.getSheetId() ?? "",
    selection: readRangeSelection(sheet, selections),
  }
}

const MARKS_CIRCLE = "marksCircle"

const markCircular = (univerAPI: FUniver, book: FWorkbook, circular: CircularCells) => {
  let marked = false
  for (const [sheetId, references] of Map.groupBy(circular, (cell) => cell.sheetId)) {
    const sheet = book.getSheetBySheetId(sheetId)?.getSheet()
    const cellValue: Record<number, Record<number, ICellData>> = {}
    for (const { row, column } of references) {
      const cell = sheet?.getCellRaw(row, column)
      if ((!cell?.f && !cell?.si) || cell.v === ErrorType.CYCLE) continue
      const cells = (cellValue[row] ??= {})
      cells[column] = { f: cell.f, si: cell.si, v: ErrorType.CYCLE, t: CellValueType.STRING }
    }
    if (Object.keys(cellValue).length === 0) continue
    marked = true
    const params = { unitId: book.getId(), subUnitId: sheetId, cellValue }
    univerAPI.syncExecuteCommand(SetRangeValuesMutation.id, params, { [MARKS_CIRCLE]: true })
  }
  return marked
}

function SheetWorkspace({
  threadId,
  artifact,
  loaded,
}: {
  threadId: string
  artifact: Artifact
  loaded: SheetContent
}) {
  const locale = use(univerLocale)
  const { scheme } = useTheme(useClientSettings().appearance.theme)
  const containerRef = useRef<HTMLDivElement>(null)
  const gridColumnRef = useRef<HTMLDivElement>(null)
  const handleRef = useRef<SheetHandle | null>(null)
  const pendingJumpRef = useRef<{ readonly tab: string; readonly range: string } | null>(null)

  const [status, setStatus] = useState<SheetSaveStatus>({ type: "saved" })
  const [comments, setComments] = useState<{ open: boolean; focused: string | null }>({ open: false, focused: null })
  const [askOpen, setAskOpen] = useState(false)
  const [agentEditCount, setAgentEditCount] = useState(0)

  const feedback = useFeedback(artifact)
  const actions = useFeedbackActions(artifact)
  const openComments = loadedFeedback(feedback).comments.filter((comment) => !comment.resolved).length

  const [ui, setUi] = useState(() => initialUiOf(loaded.workbook))
  const { tabs, activeTabId } = ui
  const { rangeLabel, formulaValue, frozenRows, format: selectionFormat } = ui.selection

  const [sync] = useState(() =>
    createSheetSync({
      id: artifact.id,
      environment: artifact.environmentId ?? null,
      loaded,
      onStatus: setStatus,
    }),
  )

  const refreshUi = () => {
    const handle = handleRef.current
    if (handle !== null) setUi(readBookUi(handle.book, handle.selections))
  }

  const jumpTo = (targetTab: string | null, rangeText: string) => {
    const book = handleRef.current?.book
    if (book === undefined) return
    let sheet = book.getActiveSheet()
    if (targetTab !== null) {
      const found =
        book.getSheetBySheetId(targetTab) ??
        book.getSheetByName(targetTab) ??
        book
          .getSheets()
          .find((candidate) => candidate.getSheetName() === targetTab || candidate.getSheetId() === targetTab)
      if (found !== null && found !== undefined) {
        book.setActiveSheet(found)
        sheet = found
      }
    }
    if (sheet === null || sheet === undefined) return
    const parsed = parseRange(rangeText)
    if (parsed === null) return
    if (parsed.end.row >= sheet.getMaxRows() || parsed.end.column >= sheet.getMaxColumns()) return
    const range = sheet.getRange(
      parsed.start.row,
      parsed.start.column,
      parsed.end.row - parsed.start.row + 1,
      parsed.end.column - parsed.start.column + 1,
    )
    range.activate()
    refreshUi()
  }

  useEffect(() => {
    const container = containerRef.current
    if (container === null) return
    const host = document.createElement("div")
    host.className = "size-full"
    container.appendChild(host)
    const { univer, univerAPI } = createUniver({
      locale: locale.type,
      locales: { [locale.type]: mergeLocales(locale.messages) },
      darkMode: document.documentElement.classList.contains("dark"),
      presets: [
        UniverSheetsCorePreset({
          container: host,
          header: false,
          toolbar: false,
          formulaBar: false,
          footer: false,
          contextMenu: true,
          disableAutoFocus: true,
        }),
      ],
    })

    const workbook = sync.current()
    const data = toUniverWorkbookData(artifact.id, workbook)
    const book = univerAPI.createWorkbook(data)
    const initialActive = activeTabOf(workbook)
    const initialSheet = initialActive === undefined ? null : book.getSheetBySheetId(initialActive.id)
    if (initialSheet) book.setActiveSheet(initialSheet)

    // FIXME: disableAutoFocus stops Univer from taking the focus on load, but also makes the grid ignore typing
    const activateGrid = () => {
      const injector = univer.__getInjector()
      injector.get(IContextService).setContextValue(DISABLE_AUTO_FOCUS_KEY, false)
      injector.get(IUniverInstanceService).focusUnit(book.getId())
    }
    host.addEventListener("pointerdown", activateGrid, { once: true, capture: true })

    const highlights = createAgentHighlights(book)
    const selections = univer.__getInjector().get(SheetsSelectionsService)
    handleRef.current = { univerAPI, book, highlights, selections }

    const readLive = () => readBook(book)
    const injector = univer.__getInjector()
    const commands = injector.get(ICommandService)
    const settling = trackSettling(commands, injector.get(LifecycleService), (cells) =>
      markCircular(univerAPI, book, cells),
    )
    // FIXME: Univer focuses the grid when it activates a cell, even after the user moved elsewhere
    const focusSub = commands.beforeCommandExecuted(({ id }) => {
      const context = injector.get(IContextService)
      if (id !== SetActivateCellEditOperation.id || context.getContextValue(DISABLE_AUTO_FOCUS_KEY)) return
      if (!isFocusOwnedOutside(host)) return
      context.setContextValue(DISABLE_AUTO_FOCUS_KEY, true)
      queueMicrotask(() => context.setContextValue(DISABLE_AUTO_FOCUS_KEY, false))
    })
    let left = false
    const grid = {
      isSettled: settling.isSettled,
      onRemote: (remote: SheetWorkbook, agentChanges: ReadonlyArray<ChangedCell>) => {
        syncBookIntoUniver(univerAPI, book, remote, left ? [] : agentChanges, highlights)
        if (left) return
        setAgentEditCount(highlights.count())
        setUi(readBookUi(book, selections))
      },
    }
    sync.attach(grid)

    const unregisterLive = registerLiveSheet(liveSheetKey(artifact.environmentId, artifact.id), {
      workbook: () => sync.settled().then(() => (left ? sync.current() : readLive())),
      activeTabId: () => book.getActiveSheet()?.getSheetId(),
    })

    const selectionSub = book.onSelectionChange(() => {
      setUi(readBookUi(book, selections))
    })

    const activeSheetSub = univerAPI.addEvent(univerAPI.Event.ActiveSheetChanged, () => {
      highlights.draw()
      setUi(readBookUi(book, selections))
    })

    const commandSub = commands.onCommandExecuted((command, options) => {
      if (IGNORED_COMMANDS.has(command.id)) return
      if (!MUTATION_COMMAND_PREFIX.test(command.id)) return
      if (sync.isApplying()) return
      const live = readLive()
      if (left) return sync.drained(live)
      highlights.drop(diffCells(sync.current(), live))
      setAgentEditCount(highlights.count())
      setUi(readBookUi(book, selections))
      sync.changed(live, options?.["fromFormula"] !== true && options?.[MARKS_CIRCLE] !== true)
    })

    const stopEvents = onPushEvent("artifact.updated", (event) => {
      if (event.artifact.id === artifact.id) {
        sync.published(event.artifact.revision)
      }
    })

    sync.open()
    const stopSaving = saveBeforeLeaving(sync.saveOnLeaving)

    return () => {
      stopEvents()
      selectionSub.dispose()
      activeSheetSub.dispose()
      unregisterLive()
      highlights.clear()
      handleRef.current = null
      host.remove()
      left = true
      void sync.close().finally(() => {
        stopSaving()
        commandSub.dispose()
        focusSub.dispose()
        settling.dispose()
        sync.detach(grid)
        univer.dispose()
      })
    }
  }, [artifact.environmentId, artifact.id, locale, sync])

  useEffect(() => {
    handleRef.current?.univerAPI.toggleDarkMode(scheme === "dark")
  }, [scheme])

  const clearAllHighlights = () => {
    handleRef.current?.highlights.clear()
    setAgentEditCount(0)
  }

  const commitFormula = ({ tabId, address }: SheetCellTarget, value: string) => {
    const book = handleRef.current?.book
    const range = book?.getSheetBySheetId(tabId)?.getRange(address)
    if (book === undefined || range === undefined) return
    range.setValue(typedUniverCell(value, range.getNumberFormat()))
    refreshUi()
  }

  const toggleFreezeHeader = () => {
    const book = handleRef.current?.book
    const sheet = book?.getActiveSheet()
    if (book === undefined || sheet === null || sheet === undefined) return
    const next = sheet.getFreeze().ySplit > 0 ? 0 : 1
    sheet.setFrozenRows(next)
    refreshUi()
  }

  const applyFormatAction = (action: SheetFormatAction) => {
    const handle = handleRef.current
    const sheet = handle?.book.getActiveSheet()
    if (handle === null || sheet === null || sheet === undefined) return
    const { book, selections } = handle
    const range = activeRangeOf(sheet, selections)
    const rect = range.getRange()
    const setStyle = (type: "ul" | "st" | "bg", value: object | null) =>
      handleRef.current?.univerAPI.syncExecuteCommand("sheet.command.set-style", {
        unitId: book.getId(),
        subUnitId: sheet.getSheetId(),
        range: rect,
        style: { type, value },
      })
    switch (action.kind) {
      case "bold":
        range.setFontWeight(selectionFormat.bold ? "normal" : "bold")
        break
      case "italic":
        range.setFontStyle(selectionFormat.italic ? "normal" : "italic")
        break
      case "underline":
        setStyle("ul", selectionFormat.underline ? null : { s: BooleanNumber.TRUE })
        break
      case "strikethrough":
        setStyle("st", selectionFormat.strikethrough ? null : { s: BooleanNumber.TRUE })
        break
      case "align":
        range.setHorizontalAlignment(action.value === "right" ? "normal" : action.value)
        break
      case "color":
        range.setFontColor(action.value)
        break
      case "fill":
        setStyle("bg", action.value === null ? null : { rgb: action.value })
        break
      case "border":
        range.setBorder(
          BorderType.ALL,
          selectionFormat.border ? BorderStyleTypes.NONE : BorderStyleTypes.THIN,
          "#d4d4d8",
        )
        break
      case "number":
        range.setNumberFormat(action.pattern)
        break
      case "decimals":
        range.setNumberFormat(adjustDecimalPattern(selectionFormat.number, action.delta))
        break
      case "fontSize":
        range.setFontSize(action.size)
        break
      case "wrap":
        range.setWrapStrategy(selectionFormat.wrap === "wrap" ? WrapStrategy.OVERFLOW : WrapStrategy.WRAP)
        break
      case "insertRowAbove":
        sheet.insertRowBefore(rect.startRow)
        break
      case "insertRowBelow":
        sheet.insertRowAfter(rect.endRow)
        break
      case "deleteRow":
        sheet.deleteRows(rect.startRow, rect.endRow - rect.startRow + 1)
        break
      case "insertColLeft":
        sheet.insertColumnBefore(rect.startColumn)
        break
      case "insertColRight":
        sheet.insertColumnAfter(rect.endColumn)
        break
      case "deleteCol":
        sheet.deleteColumns(rect.startColumn, rect.endColumn - rect.startColumn + 1)
        break
      case "clearFormat":
        range.clearFormat()
        break
    }
    refreshUi()
  }

  const selectTab = (tabId: string) => {
    const book = handleRef.current?.book
    if (book === undefined) return
    const sheet = book.getSheetBySheetId(tabId)
    if (sheet === null || sheet === undefined) return
    book.setActiveSheet(sheet)
    refreshUi()
  }

  const addTab = () => {
    const book = handleRef.current?.book
    if (book === undefined) return
    const existing = new Set(book.getSheets().map((sheet) => sheet.getSheetName()))
    let index = existing.size + 1
    while (existing.has(`Sheet ${index}`)) index += 1
    const created = book.insertSheet(`Sheet ${index}`)
    book.setActiveSheet(created)
    refreshUi()
  }

  const renameTab = (tabId: string, name: string) => {
    const book = handleRef.current?.book
    const sheet = book?.getSheetBySheetId(tabId)
    if (book === undefined || sheet === null || sheet === undefined) return
    sheet.setName(name)
    refreshUi()
  }

  const duplicateTab = (tabId: string) => {
    const book = handleRef.current?.book
    if (book === undefined) return
    const sheet = book.getSheetBySheetId(tabId)
    if (sheet === null || sheet === undefined) return
    book.setActiveSheet(sheet)
    book.duplicateActiveSheet()
    refreshUi()
  }

  const deleteTab = (tabId: string) => {
    const book = handleRef.current?.book
    if (book === undefined || book.getSheets().length <= 1) return
    const sheet = book.getSheetBySheetId(tabId)
    if (sheet === null || sheet === undefined) return
    book.deleteSheet(sheet)
    refreshUi()
  }

  const activeTabName = tabs.find((tab) => tab.id === activeTabId)?.name ?? tabs[0]?.name ?? "Sheet 1"

  const askAboutCells = async (body: string) => {
    if ((await sync.save()) === null) throw new Error(m.documents_not_saved())
    await callPromise(
      "artifacts.comment",
      { id: artifact.id, anchor: { kind: "cells", tab: activeTabName, range: rangeLabel }, body },
      { environment: artifact.environmentId },
    )
  }

  const showCommentAnchor = (comment: ArtifactComment) => {
    if (comment.anchor.kind !== "cells") return
    if (gridColumnRef.current?.checkVisibility() === true) {
      jumpTo(comment.anchor.tab, comment.anchor.range)
      return
    }
    pendingJumpRef.current = { tab: comment.anchor.tab, range: comment.anchor.range }
    startTransition(() => setComments({ open: false, focused: null }))
  }

  const attachGridKeys = (element: HTMLDivElement | null) => {
    if (element === null) return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "'") {
        event.preventDefault()
        setAskOpen((open) => !open)
        return
      }
      if (event.defaultPrevented) event.stopPropagation()
    }
    element.addEventListener("keydown", onKeyDown)
    return () => element.removeEventListener("keydown", onKeyDown)
  }

  return (
    <div className="@container flex min-h-0 flex-1 flex-col bg-background">
      <SheetFormulaBar
        activeTabId={activeTabId}
        rangeLabel={rangeLabel}
        formulaValue={formulaValue}
        frozenRows={frozenRows}
        openComments={openComments}
        commentsOpen={comments.open}
        agentEditCount={agentEditCount}
        status={status}
        onJumpToRange={(range) => jumpTo(null, range)}
        onCommitFormula={commitFormula}
        onToggleFreezeHeader={toggleFreezeHeader}
        onToggleComments={() => setComments({ open: !comments.open, focused: null })}
        onClearAgentEdits={clearAllHighlights}
        onRetrySave={() => void sync.save()}
      />
      <div className="flex min-h-0 flex-1">
        <div
          ref={(element) => {
            gridColumnRef.current = element
            if (element !== null && pendingJumpRef.current !== null && element.checkVisibility()) {
              const target = pendingJumpRef.current
              pendingJumpRef.current = null
              jumpTo(target.tab, target.range)
            }
            return attachGridKeys(element)
          }}
          className={cn("relative min-h-0 min-w-0 flex-1", comments.open && "@max-2xl:hidden")}
        >
          <div ref={containerRef} data-sheet-grid className="absolute inset-0 bg-background" />
          <SheetFormatDock
            tabName={activeTabName}
            rangeLabel={rangeLabel}
            format={selectionFormat}
            askOpen={askOpen}
            onAskOpenChange={setAskOpen}
            onAction={applyFormatAction}
            onAskSubmit={askAboutCells}
          />
        </div>
        {comments.open && (
          <CommentsPane
            threadId={artifact.threadId ?? threadId}
            feedback={feedback}
            actions={actions}
            detached={NO_DETACHED}
            focused={comments.focused}
            onShowAnchor={showCommentAnchor}
            onClose={() => startTransition(() => setComments({ open: false, focused: null }))}
          />
        )}
      </div>
      <SheetTabBar
        tabs={tabs}
        activeTabId={activeTabId}
        onSelectTab={selectTab}
        onAddTab={addTab}
        onRenameTab={renameTab}
        onDuplicateTab={duplicateTab}
        onDeleteTab={deleteTab}
      />
    </div>
  )
}
