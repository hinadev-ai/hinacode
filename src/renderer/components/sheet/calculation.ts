import type { ICommandInfo, ICommandService, IExecutionOptions } from "@univerjs/presets"
import {
  type ISetFormulaCalculationNotificationMutation,
  SetFormulaCalculationNotificationMutation,
  SetFormulaCalculationStartMutation,
} from "@univerjs/preset-sheets-core"

const CALCULATION_STARTS_WITHIN_MS = 100

export const isCalculatedResult = ({ id }: ICommandInfo, options?: IExecutionOptions) =>
  id === "sheet.mutation.set-range-values" && options?.["fromFormula"] === true

export const trackCalculation = (commands: ICommandService, onSettled: () => void) => {
  let calculating = true
  let unsettled = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const wait = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (calculating || !unsettled) return
      unsettled = false
      onSettled()
    }, CALCULATION_STARTS_WITHIN_MS)
  }
  const edited = () => {
    unsettled = true
    wait()
  }

  const subscription = commands.onCommandExecuted((command, options) => {
    if (isCalculatedResult(command, options)) unsettled = true
    if (command.id === SetFormulaCalculationStartMutation.id) calculating = true
    if (command.id !== SetFormulaCalculationNotificationMutation.id) return
    const { functionsExecutedState } = command.params as ISetFormulaCalculationNotificationMutation
    if (functionsExecutedState === undefined) return
    calculating = false
    wait()
  })

  return {
    edited,
    dispose: () => {
      clearTimeout(timer)
      subscription.dispose()
    },
  }
}
