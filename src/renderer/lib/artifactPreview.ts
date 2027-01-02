import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { useEffect } from "react"
import type { Artifact } from "../../shared/artifact.ts"
import { useArtifacts } from "../stores/artifacts.ts"
import { useTheme } from "./appearance.ts"
import { artifactPreviewAtom } from "./rpc.ts"
import { useClientSettings } from "./settings.ts"

const previewedRevisions = new WeakMap<ReturnType<typeof artifactPreviewAtom>, number>()

export function useArtifactPreview(threadId: string, artifact: Artifact) {
  const { scheme } = useTheme(useClientSettings().appearance.theme)
  const previewAtom = artifactPreviewAtom(artifact.environmentId ?? null, artifact.id, artifact.version, scheme)
  const preview = useAtomValue(previewAtom)
  const refreshPreview = useAtomRefresh(previewAtom)
  const open = useArtifacts((state) => state.selected[threadId] === artifact.id)
  const revision = artifact.revision ?? 0
  useEffect(() => {
    const previewed = previewedRevisions.get(previewAtom)
    if (previewed === revision || (open && previewed !== undefined)) return
    previewedRevisions.set(previewAtom, revision)
    if (previewed !== undefined) refreshPreview()
  }, [open, revision, previewAtom, refreshPreview])
  return preview
}
