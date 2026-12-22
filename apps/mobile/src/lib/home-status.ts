import type { ConnectionStatus } from "./connection"

export type HomeStatus = "connecting" | "approval" | "loading" | "noProjects" | null

export const homeStatus = (
  load: "loading" | "ready" | "error",
  hasProjects: boolean,
  connection: ConnectionStatus,
): HomeStatus => {
  if (hasProjects) return null
  if (load === "ready") return "noProjects"
  if (load === "error") return null
  if (connection === "approval") return "approval"
  return connection === "connecting" || connection === "offline" ? "connecting" : "loading"
}
