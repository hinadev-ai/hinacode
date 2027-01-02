import type { Project } from "../../shared/domain.ts"
import { type Cloud, environmentOf } from "./environments.ts"
import type { EnvironmentId } from "./rpc.ts"

export function pickChats(
  projects: ReadonlyArray<Project>,
  clouds: ReadonlyArray<Cloud>,
  current: EnvironmentId = null,
): Project | undefined {
  const reachable = projects.filter((project) => {
    const environment = environmentOf(project)
    return (
      project.kind === "chats" &&
      (environment === null || clouds.some((cloud) => cloud.id === environment && cloud.status === "connected"))
    )
  })
  return (
    reachable.find((project) => environmentOf(project) === null) ??
    reachable.find((project) => environmentOf(project) === current) ??
    reachable[0]
  )
}
