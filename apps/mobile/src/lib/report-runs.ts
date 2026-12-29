import { isWorkerReportId } from "@shared/coordinatorEvents.ts"

export interface ReportRuns {
  readonly cells: readonly string[]
  readonly runs: ReadonlyMap<string, readonly string[]>
}

export function reportRuns(messageIds: readonly string[]): ReportRuns {
  const cells: string[] = []
  const runs = new Map<string, readonly string[]>()
  let run: string[] = []
  const close = () => {
    const oldest = run[0]
    if (oldest === undefined) return
    cells.push(oldest)
    runs.set(oldest, run)
    run = []
  }
  for (const id of messageIds) {
    if (isWorkerReportId(id)) {
      run.unshift(id)
      continue
    }
    close()
    cells.push(id)
  }
  close()
  return { cells, runs }
}
