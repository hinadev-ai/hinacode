import { useAtomValue } from "@effect/atom-react"
import type { Artifact } from "@shared/artifact.ts"
import { AsyncResult, Atom } from "effect/reactivity"
import { useShallow } from "zustand/react/shallow"
import { artifactsAtom, threadShowing } from "@/lib/artifacts"
import type { RpcError } from "@/lib/connection"
import { type MentionNames, mentionsIn } from "@/lib/mentions"
import { useThreads } from "@/stores/threads"

const noArtifacts: Atom.Atom<AsyncResult.AsyncResult<readonly Artifact[], RpcError>> = Atom.make(
  AsyncResult.success([]),
)

export function useMentionNames(text: string, threadId?: string): MentionNames {
  const mentions = mentionsIn(text)
  const idsOf = (wanted: "thread" | "artifact") => mentions.flatMap(({ kind, id }) => (kind === wanted ? [id] : []))
  const threadIds = idsOf("thread")
  const artifactIds = idsOf("artifact")
  const threads = useThreads(
    useShallow((state) => Object.fromEntries(threadIds.map((id) => [id, state.byId[id]?.title]))),
  )
  const published = AsyncResult.getOrElse(
    useAtomValue(artifactIds.length > 0 ? artifactsAtom(undefined) : noArtifacts),
    (): readonly Artifact[] => [],
  )
  const mentioned = published.filter(({ id }) => artifactIds.includes(id))
  const artifacts = useThreads(
    useShallow((state) =>
      Object.fromEntries(
        mentioned.flatMap((artifact) =>
          threadId === undefined || threadShowing(state, artifact, threadId) !== undefined
            ? [[artifact.id, artifact.title]]
            : [],
        ),
      ),
    ),
  )
  return { threads, artifacts }
}
