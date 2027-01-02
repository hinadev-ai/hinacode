import type { SheetWorkbook } from "../../../shared/artifact.ts"
import type { EnvironmentId } from "../../lib/rpc.ts"

export type LiveSheet = {
  readonly workbook: () => Promise<SheetWorkbook>
  readonly activeTabId: () => string | undefined
}

const openSheets = new Map<string, LiveSheet>()

export const liveSheetKey = (environment: EnvironmentId | undefined, id: string) =>
  JSON.stringify([environment ?? null, id])

export const registerLiveSheet = (key: string, sheet: LiveSheet) => {
  openSheets.set(key, sheet)
  return () => {
    if (openSheets.get(key) === sheet) openSheets.delete(key)
  }
}

export const liveSheet = (key: string) => openSheets.get(key)
