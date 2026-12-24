import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { publishedArtifact, publishedKind, publishedTitle, toolArgument } from "../../shared/agent.ts"
import type { ArtifactKind, ArtifactPreview, WhiteboardElement } from "../../shared/artifact.ts"
import type { MessagePart } from "../../shared/domain.ts"
import { documentOutline, type OutlineBlock, outlineSections } from "../../shared/documentOutline.ts"
import { pageSummary } from "../../shared/pageSummary.ts"
import { whiteboardPreview } from "../../shared/whiteboardThumbnail.ts"
import { useTheme } from "../lib/appearance.ts"
import { artifactPreviewAtom, type EnvironmentId } from "../lib/rpc.ts"
import { useClientSettings } from "../lib/settings.ts"
import { m } from "../paraglide/messages.js"
import { getLocale } from "../paraglide/runtime.js"
import { ArtifactPreviewThumb } from "./ArtifactPreviewThumb.tsx"
import { Highlighted } from "./FindHighlight.tsx"
import { ShimmerText } from "./ShimmerText.tsx"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

const stringArgument = (input: unknown, key: string) => {
  const value = toolArgument(input, key)
  return typeof value === "string" && value !== "" ? value : null
}

const inlinePageHtml = (input: unknown) => {
  const files = toolArgument(input, "files")
  if (!Array.isArray(files)) return null
  const entry = stringArgument(input, "entry") ?? "index.html"
  const match = files.find(
    (file): file is Record<string, unknown> =>
      typeof file === "object" && file !== null && (file as Record<string, unknown>)["path"] === entry,
  )
  const content = match?.["content"]
  return typeof content === "string" && content !== "" ? content : null
}

const inlineWhiteboardElements = (input: unknown): ReadonlyArray<WhiteboardElement> => {
  const elements = toolArgument(input, "elements")
  if (!Array.isArray(elements)) return []
  return elements.filter(
    (element): element is WhiteboardElement =>
      typeof element === "object" && element !== null && typeof (element as Record<string, unknown>)["id"] === "string",
  )
}

const listFormats = new Map<string, Intl.ListFormat>()

const listFormat = (locale: string) => {
  const known = listFormats.get(locale)
  if (known !== undefined) return known
  const created = new Intl.ListFormat(locale, { type: "conjunction", style: "narrow" })
  listFormats.set(locale, created)
  return created
}

const sectionsLine = (blocks: ReadonlyArray<OutlineBlock>) => {
  const { shown, more } = outlineSections(blocks)
  if (shown.length === 0) return null
  const listed = listFormat(getLocale()).format(shown)
  return more > 0 ? m.artifact_card_more_sections({ sections: listed, count: more }) : listed
}

const kindLabels = {
  page: m.artifact_card_page,
  document: m.artifact_card_document,
  whiteboard: m.artifact_card_whiteboard,
  sheet: m.artifact_card_sheet,
} satisfies Record<ArtifactKind, () => string>

const sheetTabsSummary = (tabs: ReadonlyArray<{ readonly name: string }>) => {
  const names = tabs.map((tab) => tab.name).filter((name) => name !== "")
  if (names.length === 0) return null
  return listFormat(getLocale()).format(names.slice(0, 3))
}

const cardContent = (call: ToolCall, result: string | null) => {
  const kind = publishedKind(call.name) ?? "page"
  const isDocument = kind === "document"
  const markdown = isDocument ? stringArgument(call.input, "markdown") : null
  const outline = markdown === null ? null : documentOutline(markdown)
  const html = kind === "page" ? inlinePageHtml(call.input) : null
  const whiteboard = kind === "whiteboard" ? whiteboardPreview(inlineWhiteboardElements(call.input)) : null
  const untitled = isDocument ? m.documents_untitled() : m.artifact_untitled()
  return {
    kind,
    blocks: isDocument ? (outline?.blocks ?? null) : null,
    whiteboardBoxes: whiteboard?.boxes,
    published: result === null ? null : publishedArtifact(result),
    title:
      stringArgument(call.input, "title") ??
      outline?.title ??
      (result === null ? null : publishedTitle(result)) ??
      untitled,
    summary:
      outline !== null ? (outline.lede ?? sectionsLine(outline.blocks)) : html !== null ? pageSummary(html) : null,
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
  summary,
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
  summary: string | null
  onClick: () => void
}) {
  const resolvedSummary =
    summary ??
    (preview?.kind === "page"
      ? preview.summary
      : preview?.kind === "document"
        ? (preview.outline.lede ?? sectionsLine(preview.outline.blocks))
        : preview?.kind === "sheet"
          ? sheetTabsSummary(preview.tabs)
          : null)

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={m.artifact_open({ title })}
      className="group/card my-2 flex w-full max-w-md min-w-0 items-center gap-3.5 rounded-xl bg-muted/50 p-2.5 pe-4 text-start pressable outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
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
        <CardMeta kind={kind} publishing={publishing} version={version} />
        <span dir="auto" className="truncate text-sm font-medium text-artifact-title" title={title}>
          <Highlighted text={title} />
        </span>
        {resolvedSummary !== null && (
          <span dir="auto" className="line-clamp-2 text-xs/relaxed text-pretty text-muted-foreground">
            {resolvedSummary}
          </span>
        )}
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
  summary,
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
  summary: string | null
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
      summary={summary}
      onClick={onClick}
    />
  )
}

const hasBridge = () => typeof window !== "undefined" && typeof window.hinacode?.rpc === "function"

export function ArtifactCard({
  call,
  result,
  environment = null,
  onOpen,
}: {
  call: ToolCall
  result: string | null
  environment?: EnvironmentId
  onOpen: (id: string | null) => void
}) {
  const { kind, blocks, whiteboardBoxes, published, title, summary } = cardContent(call, result)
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
        summary={summary}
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
      summary={summary}
      onClick={open}
    />
  )
}
