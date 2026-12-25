import { useAtomValue } from "@effect/atom-react"
import type { Artifact } from "@shared/artifact.ts"
import { AsyncResult, Atom } from "effect/reactivity"
import { artifactsAtom } from "@/lib/artifacts"
import type { RpcError } from "@/lib/connection"
import { type MentionNames, mentionsIn } from "@/lib/mentions"
import { useThreads } from "@/stores/threads"

const noArtifacts: Atom.Atom<AsyncResult.AsyncResult<readonly Artifact[], RpcError>> = Atom.make(
  AsyncResult.success([]),
)
const noThreads: MentionNames["threads"] = {}

export function useMentionNames(text: string): MentionNames {
  const mentions = mentionsIn(text)
  const hasThread = mentions.some(({ kind }) => kind === "thread")
  const hasArtifact = mentions.some(({ kind }) => kind === "artifact")
  const threads = useThreads((state) => (hasThread ? state.byId : noThreads))
  const artifacts = useAtomValue(hasArtifact ? artifactsAtom(undefined) : noArtifacts)
  const known = AsyncResult.getOrElse(artifacts, (): readonly Artifact[] => [])
  return { threads, artifacts: Object.fromEntries(known.map((artifact) => [artifact.id, artifact])) }
}
