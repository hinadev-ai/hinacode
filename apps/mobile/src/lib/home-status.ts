import type { ConnectionStatus } from "./connection"

export type HomeStatus = "loading" | "noProjects" | null

export const homeStatus = (
  load: "loading" | "ready" | "error",
  hasProjects: boolean,
  _connection: ConnectionStatus,
): HomeStatus => {
  if (hasProjects) return null
  if (load === "loading") return "loading"
  if (load === "ready") return "noProjects"
  return null
}
