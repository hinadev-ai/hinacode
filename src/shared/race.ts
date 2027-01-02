import type { Thread } from "./domain.ts"

export const raceContenders = (byId: Readonly<Record<string, Thread>>, raceId: string | null | undefined): Thread[] => {
  if (!raceId) return []
  return Object.values(byId)
    .filter((candidate) => candidate.raceId === raceId && candidate.status !== "archived")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}
