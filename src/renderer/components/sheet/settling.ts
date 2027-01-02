import {
  FormulaExecutedStateType,
  type ISetFormulaCalculationNotificationMutation,
  SetFormulaCalculationNotificationMutation,
  SetFormulaCalculationStartMutation,
} from "@univerjs/preset-sheets-core"
import { type ICommandService, type LifecycleService, LifecycleStages } from "@univerjs/presets"

const QUIET_MS = 100

export type CircularCells = NonNullable<ISetFormulaCalculationNotificationMutation["circularReferences"]>

export const trackSettling = (
  commands: ICommandService,
  lifecycle: LifecycleService,
  markCircular: (cells: CircularCells) => boolean,
) => {
  let canCalculate = false
  let calculating = false
  let settled = false
  let circular: CircularCells = []
  let timer: ReturnType<typeof setTimeout> | undefined

  const waitForQuiet = (canRepeat = true) => {
    clearTimeout(timer)
    settled = false
    if (calculating || !canCalculate) return
    const due = performance.now() + QUIET_MS
    timer = setTimeout(() => {
      const wasBlocked = performance.now() > due + QUIET_MS
      if (wasBlocked && canRepeat) return waitForQuiet(false)
      const cells = circular
      circular = []
      settled = !markCircular(cells)
    }, QUIET_MS)
  }

  const subscription = commands.onCommandExecuted(({ id, params }) => {
    if (id === SetFormulaCalculationStartMutation.id) {
      calculating = true
      circular = []
    } else if (id === SetFormulaCalculationNotificationMutation.id) {
      const { circularReferences, functionsExecutedState } = params as ISetFormulaCalculationNotificationMutation
      if (functionsExecutedState === undefined) return
      calculating = false
      circular = functionsExecutedState === FormulaExecutedStateType.STOP_EXECUTION ? [] : (circularReferences ?? [])
    } else if (!/^(sheet|formula)\.mutation\./.test(id)) return
    waitForQuiet()
  })
  const rendered = lifecycle.lifecycle$.subscribe((stage) => {
    if (canCalculate || stage < LifecycleStages.Rendered) return
    canCalculate = true
    waitForQuiet()
  })

  return {
    isSettled: () => settled,
    dispose: () => {
      clearTimeout(timer)
      subscription.dispose()
      rendered.unsubscribe()
    },
  }
}
