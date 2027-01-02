import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { publishedArtifact, publishedKind, toolArgument } from "../../shared/agent.ts"
import type { ArtifactKind, ArtifactPreview, WhiteboardElement } from "../../shared/artifact.ts"
import type { MessagePart } from "../../shared/domain.ts"
import { documentOutline, type OutlineBlock } from "../../shared/documentOutline.ts"
import { whiteboardPreview } from "../../shared/whiteboardThumbnail.ts"
import { useTheme } from "../lib/appearance.ts"
import { publishedCardTitle } from "../lib/publishedVersions.ts"
import { artifactPreviewAtom, type EnvironmentId } from "../lib/rpc.ts"
import { useClientSettings } from "../lib/settings.ts"
import { m } from "../paraglide/messages.js"
import { ArtifactPreviewThumb } from "./ArtifactPreviewThumb.tsx"
import { Highlighted } from "./FindHighlight.tsx"
import { ShimmerText } from "./ShimmerText.tsx"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

const stringArgument = (input: unknown, key: string) => {
  const value = toolArgument(input, key)
  return typeof value === "string" && value !== "" ? value : null
}

const inlineWhiteboardElements = (input: unknown): ReadonlyArray<WhiteboardElement> => {
  const elements = toolArgument(input, "elements")
  if (!Array.isArray(elements)) return []
  return elements.filter(
    (element): element is WhiteboardElement =>
      typeof element === "object" && element !== null && typeof (element as Record<string, unknown>)["id"] === "string",
  )
}

export const kindLabels = {
  page: m.artifact_card_page,
  document: m.artifact_card_document,
  whiteboard: m.artifact_card_whiteboard,
  sheet: m.artifact_card_sheet,
} satisfies Record<ArtifactKind, () => string>

const cardContent = (call: ToolCall, result: string | null) => {
  const kind = publishedKind(call.name) ?? "page"
  const isDocument = kind === "document"
  const markdown = isDocument ? stringArgument(call.input, "markdown") : null
  const outline = markdown === null ? null : documentOutline(markdown)
  const whiteboard = kind === "whiteboard" ? whiteboardPreview(inlineWhiteboardElements(call.input)) : null
  return {
    kind,
    blocks: isDocument ? (outline?.blocks ?? null) : null,
    whiteboardBoxes: whiteboard?.boxes,
    published: result === null ? null : publishedArtifact(result),
    title: publishedCardTitle(call, result),
  }
}

function CardMeta({ kind, publishing, version }: { kind: ArtifactKind; publishing: boolean; version: number | null }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <span>{kindLabels[kind]()}</span>
      {(publishing || version !== null) && <span aria-hidden>·</span>}
      {publishing ? (
        <ShimmerText as="span" text={m.artifact_card_publishing()} />
      ) : (
        version !== null && <span className="tabular-nums">{m.artifacts_version({ version })}</span>
      )}
    </span>
  )
}

function CardFrame({
  kind,
  blocks,
  whiteboardBoxes,
  preview,
  loading,
  publishing,
  version,
  title,
  current,
  onClick,
}: {
  kind: ArtifactKind
  blocks: ReadonlyArray<OutlineBlock> | null
  whiteboardBoxes: ReturnType<typeof whiteboardPreview>["boxes"] | undefined
  preview: ArtifactPreview | null
  loading: boolean
  publishing: boolean
  version: number | null
  title: string
  current: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={m.artifact_open({ title })}
      aria-current={current || undefined}
      className="aria-[current=true]:bg-muted aria-[current=true]:inset-ring-2 aria-[current=true]:inset-ring-ring group/card flex w-72 max-w-full min-w-0 items-center gap-3 rounded-xl bg-muted/50 p-2.5 text-start pressable outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ArtifactPreviewThumb
        kind={kind}
        variant="compact"
        preview={preview}
        blocks={blocks}
        whiteboardBoxes={whiteboardBoxes}
        loading={publishing || loading}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span dir="auto" className="line-clamp-2 text-sm font-medium wrap-anywhere text-artifact-title" title={title}>
          <Highlighted text={title} />
        </span>
        <CardMeta kind={kind} publishing={publishing} version={version} />
      </span>
    </button>
  )
}

function PublishedArtifactCard({
  environment,
  id,
  version,
  kind,
  blocks,
  whiteboardBoxes,
  publishing,
  title,
  current,
  onClick,
}: {
  environment: EnvironmentId
  id: string
  version: number
  kind: ArtifactKind
  blocks: ReadonlyArray<OutlineBlock> | null
  whiteboardBoxes: ReturnType<typeof whiteboardPreview>["boxes"] | undefined
  publishing: boolean
  title: string
  current: boolean
  onClick: () => void
}) {
  const { scheme } = useTheme(useClientSettings().appearance.theme)
  const result = useAtomValue(artifactPreviewAtom(environment, id, version, scheme))
  const preview = AsyncResult.getOrElse(result, () => null)
  const loading = AsyncResult.isInitial(result) && kind === "page"
  return (
    <CardFrame
      kind={kind}
      blocks={blocks}
      whiteboardBoxes={whiteboardBoxes}
      preview={preview}
      loading={loading}
      publishing={publishing}
      version={version}
      title={title}
      current={current}
      onClick={onClick}
    />
  )
}

const hasBridge = () => typeof window !== "undefined" && typeof window.hinacode?.rpc === "function"

export function ArtifactCard({
  call,
  result,
  environment = null,
  current = false,
  onOpen,
}: {
  call: ToolCall
  result: string | null
  environment?: EnvironmentId
  current?: boolean
  onOpen: (id: string | null) => void
}) {
  const { kind, blocks, whiteboardBoxes, published, title } = cardContent(call, result)
  const publishing = call.status === "running"
  const open = () => onOpen(published?.id ?? null)

  if (published !== null && !publishing && hasBridge()) {
    return (
      <PublishedArtifactCard
        environment={environment}
        id={published.id}
        version={published.version}
        kind={kind}
        blocks={blocks}
        whiteboardBoxes={whiteboardBoxes}
        publishing={publishing}
        title={title}
        current={current}
        onClick={open}
      />
    )
  }

  return (
    <CardFrame
      kind={kind}
      blocks={blocks}
      whiteboardBoxes={whiteboardBoxes}
      preview={null}
      loading={false}
      publishing={publishing}
      version={published?.version ?? null}
      title={title}
      current={current}
      onClick={open}
    />
  )
}
