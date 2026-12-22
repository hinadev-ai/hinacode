import { useActiveSignal, useConnectionActive, useThreadsActive } from "@/hooks/use-active"
import { type Server, useConnection } from "@/lib/connection"
import { shownServers, type ThreadFilter } from "@/lib/thread-filter"
import { usePreferences } from "@/stores/preferences"
import { useThreads } from "@/stores/threads"

export function useProjectServer(projectId: string | undefined): Server | undefined {
  const signal = useActiveSignal()
  const serverId = useThreadsActive(
    (state) => state.projects.find((project) => project.id === projectId)?.environmentId,
    signal,
  )
  return useConnectionActive((state) => state.servers.find((server) => server.id === serverId), signal)
}

export function useThreadServer(threadId: string): Server | undefined {
  const projectId = useThreads((state) => state.byId[threadId]?.projectId)
  return useProjectServer(projectId)
}

export function useThreadFeature(threadId: string, feature: string) {
  const server = useThreadServer(threadId)
  const everyServer = useConnection((state) => state.features.has(feature))
  return server === undefined ? everyServer : server.features.has(feature)
}

export const useVmScreenServed = (threadId: string) => useThreadFeature(threadId, "vm-screen")

export function useThreadConnection(threadId: string) {
  const server = useThreadServer(threadId)
  const any = useConnection((state) => state.status)
  return server?.status ?? any
}

export const serverName = (server: Pick<Server, "name" | "hosts">) => server.name ?? server.hosts[0]

export function useSeveralServers() {
  return useConnectionActive((state) => state.servers.length > 1, useActiveSignal())
}

export function useShownServers(): ReadonlySet<string> | null {
  const servers = useConnection((state) => state.servers)
  const filter = usePreferences((state) => state.environmentFilter)
  return shownServers(filter, servers)
}

export function useThreadFilter(): ThreadFilter {
  const servers = useShownServers()
  const projectIds = usePreferences((state) => state.projectIds)
  return { servers, projectIds }
}
