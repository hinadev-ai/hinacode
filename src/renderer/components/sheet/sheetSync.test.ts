import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { SheetContent, SheetWorkbook } from "../../../shared/artifact.ts"

type Outcome = { type: "saved"; version: number; revision: number } | ({ type: "conflict" } & SheetContent)
const saves: Array<SheetWorkbook> = []
let answers: Array<Outcome | Error | Promise<Outcome>> = []
let revision = 1
vi.mock("../../lib/rpc.ts", () => ({
  RpcError: class extends Error {},
  callPromise: async (method: string, input: { workbook: SheetWorkbook }) => {
    if (method !== "artifacts.saveSheet") return null
    saves.push(input.workbook)
    revision += 1
    const answer = (await answers.shift()) ?? { type: "saved", version: revision, revision }
    if (answer instanceof Error) throw answer
    return answer
  },
}))
const { createSheetSync } = await import("./sheetSync.ts")

const book = (cells: SheetWorkbook["tabs"][number]["cells"]): SheetWorkbook => ({
  tabs: [{ id: "a", name: "A", cells }],
  activeTab: "a",
})
const START = book({ A1: { input: 1 }, B1: { input: "=A1*10", value: 10 } })
const EDITED = book({ A1: { input: 2 }, B1: { input: "=A1*10", value: 10 } })
const SETTLED = book({ A1: { input: 2 }, B1: { input: "=A1*10", value: 20 } })

const open = (isSettled: () => boolean, onRemote: (workbook: SheetWorkbook) => void = () => {}) => {
  const sync = createSheetSync({
    id: expect.getState().currentTestName!,
    environment: null,
    loaded: { version: 1, revision: 1, workbook: START },
    onStatus: () => {},
  })
  sync.attach({ isSettled, onRemote })
  return sync
}

beforeEach(() => {
  vi.useFakeTimers()
  saves.length = 0
  answers = []
  revision = 1
})
afterEach(() => vi.useRealTimers())

test("a save waits for the calculation and then holds its results", async () => {
  let settled = false
  const sync = open(() => settled)
  sync.changed(EDITED, true)
  await vi.advanceTimersByTimeAsync(3000)
  expect(saves).toEqual([])
  sync.changed(SETTLED, false)
  settled = true
  await vi.advanceTimersByTimeAsync(600)
  expect(saves).toEqual([SETTLED])
})

test("a calculation that never ends delays an edit, but does not block it", async () => {
  const sync = open(() => false)
  sync.changed(EDITED, true)
  await vi.advanceTimersByTimeAsync(11_000)
  expect(saves).toEqual([EDITED])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(saves).toEqual([EDITED])
})

test("leaving sends the edit at once, waits less than two seconds, and saves the results if they come", async () => {
  let settled = false
  const sync = open(() => settled)
  sync.changed(EDITED, true)
  const left = sync.saveOnLeaving()
  await vi.advanceTimersByTimeAsync(0)
  expect(saves).toEqual([EDITED])
  sync.changed(SETTLED, false)
  settled = true
  await vi.advanceTimersByTimeAsync(100)
  await left
  expect(saves).toEqual([EDITED, SETTLED])

  settled = false
  sync.changed(START, true)
  const again = sync.saveOnLeaving()
  await vi.advanceTimersByTimeAsync(1700)
  await again
  expect(saves.at(-1)).toEqual(START)
})

test("a page that unloads sends the edit of a save that already waits, without a timer", async () => {
  const sync = open(() => false)
  sync.changed(EDITED, true)
  await vi.advanceTimersByTimeAsync(1000)
  expect(saves).toEqual([])
  void sync.saveOnLeaving()
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve()
  expect(saves).toEqual([EDITED])
})

test("leaving a settled sheet sends an edit merged with an agent's change before its calculation ends", async () => {
  let settled = true
  const sync = open(
    () => settled,
    () => {
      settled = false
    },
  )
  const agent = book({ ...START.tabs[0]!.cells, C1: { input: "agent" } })
  answers = [{ type: "conflict", version: 5, revision: 5, workbook: agent }]
  sync.changed(EDITED, true)
  const left = sync.saveOnLeaving()
  await vi.advanceTimersByTimeAsync(100)
  expect(saves).toHaveLength(2)
  expect(saves[1]?.tabs[0]?.cells).toMatchObject({ A1: { input: 2 }, C1: { input: "agent" } })
  await vi.advanceTimersByTimeAsync(2000)
  await left
  expect(saves).toHaveLength(2)
})

test("leaving tries a failed save once more, and keeps an agent's change that came between", async () => {
  const sync = open(() => true)
  const agent = book({ ...START.tabs[0]!.cells, C1: { input: "agent" } })
  answers = [new Error("offline"), { type: "conflict", version: 5, revision: 5, workbook: agent }]
  sync.changed(EDITED, true)
  await sync.saveOnLeaving()
  expect(saves.at(-1)?.tabs[0]?.cells).toMatchObject({ A1: { input: 2 }, C1: { input: "agent" } })
  const count = saves.length
  await vi.advanceTimersByTimeAsync(5000)
  expect(saves).toHaveLength(count)
})

test("a half finished calculation without an edit is not saved when the sheet closes", async () => {
  const sync = open(() => false)
  sync.changed(book({ A1: { input: 1 }, B1: { input: "=A1*10", value: 0 } }), false)
  const closed = sync.close()
  await vi.advanceTimersByTimeAsync(2000)
  await closed
  expect(saves).toEqual([])
  expect(open(() => true).current()).toEqual(START)
})

test("without a grid an edit is saved and the sheet closes", async () => {
  const sync = createSheetSync({
    id: "no-grid",
    environment: null,
    loaded: { version: 1, revision: 1, workbook: START },
    onStatus: () => {},
  })
  sync.changed(EDITED, true)
  await sync.close()
  expect(saves).toEqual([EDITED])
})

test("an agent's edit that meets a closing sheet is kept with the results", async () => {
  let settled = false
  let grid = EDITED
  const sync = open(
    () => settled,
    (workbook) => {
      grid = workbook
    },
  )
  const agent = book({ ...START.tabs[0]!.cells, C1: { input: "agent" } })
  answers = [{ type: "conflict", version: 5, revision: 5, workbook: agent }]
  sync.changed(EDITED, true)
  const closed = sync.close()
  await vi.advanceTimersByTimeAsync(40)
  expect(grid.tabs[0]?.cells["C1"]?.input).toBe("agent")
  const cells = { ...grid.tabs[0]!.cells, B1: SETTLED.tabs[0]!.cells["B1"]! }
  sync.drained(book(cells))
  settled = true
  await vi.advanceTimersByTimeAsync(100)
  await closed
  expect(saves.at(-1)?.tabs[0]?.cells).toEqual(cells)
})

test("an edit in a reopened sheet wins over what the closing view still saves", async () => {
  let settled = false
  const old = open(() => settled)
  old.changed(EDITED, true)
  answers = [
    { type: "saved", version: 2, revision: 2 },
    { type: "saved", version: 3, revision: 3 },
    { type: "conflict", version: 3, revision: 3, workbook: SETTLED },
  ]
  const closed = old.close()
  const next = open(() => true)
  next.open()
  next.changed(book({ A1: { input: 3 }, B1: { input: "=A1*10", value: 30 } }), true)
  await vi.advanceTimersByTimeAsync(100)
  old.drained(SETTLED)
  settled = true
  await vi.advanceTimersByTimeAsync(2000)
  await closed
  expect(saves.at(-1)?.tabs[0]?.cells["A1"]?.input).toBe(3)
  expect(next.current().tabs[0]?.cells["A1"]?.input).toBe(3)
})

test("results that fail to save do not bring a saved edit back over an agent's change", async () => {
  let settled = false
  const old = open(() => settled)
  old.changed(EDITED, true)
  const first = Promise.withResolvers<Outcome>()
  answers = [first.promise, new Error("offline")]
  const closed = old.close()
  await vi.advanceTimersByTimeAsync(10)
  old.drained(SETTLED)
  first.resolve({ type: "saved", version: 2, revision: 2 })
  settled = true
  await vi.advanceTimersByTimeAsync(2000)
  await closed
  answers = [{ type: "conflict", version: 9, revision: 9, workbook: START }]
  const next = open(() => true)
  next.open()
  await vi.advanceTimersByTimeAsync(2000)
  expect(next.current().tabs[0]?.cells["A1"]?.input).toBe(1)
})
