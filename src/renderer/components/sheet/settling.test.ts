import {
  SetFormulaCalculationNotificationMutation,
  SetFormulaCalculationStartMutation,
} from "@univerjs/preset-sheets-core"
import { type ICommandService, type LifecycleService, LifecycleStages } from "@univerjs/presets"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { trackSettling } from "./settling.ts"

const start = () => {
  let run: (command: { id: string; params?: unknown }) => void = () => {}
  let show: (stage: LifecycleStages) => void = () => {}
  const commands = { onCommandExecuted: (listener: typeof run) => ((run = listener), { dispose: () => {} }) }
  const lifecycle = {
    lifecycle$: { subscribe: (listener: typeof show) => ((show = listener), { unsubscribe: () => {} }) },
  }
  const settling = trackSettling(
    commands as unknown as ICommandService,
    lifecycle as unknown as LifecycleService,
    () => false,
  )
  return {
    settling,
    run: (id: string, params?: unknown) => run({ id, params }),
    show: () => show(LifecycleStages.Rendered),
  }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

test("a sheet settles after the grid is shown and its calculation ended", async () => {
  const { settling, run, show } = start()
  await vi.advanceTimersByTimeAsync(1000)
  expect(settling.isSettled()).toBe(false)
  show()
  run(SetFormulaCalculationStartMutation.id)
  await vi.advanceTimersByTimeAsync(1000)
  expect(settling.isSettled()).toBe(false)
  run(SetFormulaCalculationNotificationMutation.id, { functionsExecutedState: 3 })
  await vi.advanceTimersByTimeAsync(150)
  expect(settling.isSettled()).toBe(true)
})

test("a sheet settles in a hidden window, where every timer runs late", async () => {
  let now = 0
  vi.spyOn(performance, "now").mockImplementation(() => (now += 1000))
  const { settling, show } = start()
  show()
  await vi.advanceTimersByTimeAsync(3000)
  expect(settling.isSettled()).toBe(true)
})
