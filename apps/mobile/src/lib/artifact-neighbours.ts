import type { Artifact } from "@shared/artifact.ts"

export function artifactNeighbours(artifacts: readonly Artifact[], threadId: string, artifactId: string) {
  const siblings = artifacts
    .filter((artifact) => artifact.threadId === threadId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const index = siblings.findIndex(({ id }) => id === artifactId)
  return {
    previous: index === -1 ? undefined : siblings[index - 1],
    next: index === -1 ? undefined : siblings[index + 1],
    position: index + 1,
    count: siblings.length,
  }
}

export function newestByThread(artifacts: readonly Artifact[]): ReadonlyMap<string, Artifact> {
  const newest = new Map<string, Artifact>()
  for (const artifact of artifacts) {
    if (artifact.threadId === undefined) continue
    const known = newest.get(artifact.threadId)
    if (known === undefined || known.updatedAt < artifact.updatedAt) newest.set(artifact.threadId, artifact)
  }
  return newest
}
