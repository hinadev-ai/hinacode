import type { ReactNode } from "react"
import {
  FileTextIcon,
  fileTextIconShape,
  FlowIcon,
  flowIconShape,
  LayoutIcon,
  layoutIconShape,
  TableIcon,
  tableIconShape,
} from "@hinacode/icons"
import type { Artifact } from "../../../shared/artifact.ts"

const icons = {
  page: { Icon: LayoutIcon, shape: layoutIconShape },
  document: { Icon: FileTextIcon, shape: fileTextIconShape },
  whiteboard: { Icon: FlowIcon, shape: flowIconShape },
  sheet: { Icon: TableIcon, shape: tableIconShape },
} satisfies Record<NonNullable<Artifact["kind"]>, { Icon: typeof LayoutIcon; shape: ReactNode }>

const iconOf = (artifact: Pick<Artifact, "kind">) => icons[artifact.kind ?? "page"]

export const artifactKindIconShape = (artifact: Pick<Artifact, "kind">) => iconOf(artifact).shape

export function ArtifactKindIcon({ artifact, className }: { artifact: Artifact; className?: string }) {
  const { Icon } = iconOf(artifact)
  return <Icon aria-hidden className={className} />
}
