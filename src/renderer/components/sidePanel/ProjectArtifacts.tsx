import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "@hinacode/icons"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { useEffect, useId, useRef, useState } from "react"
import { type Artifact, artifactKindOf } from "../../../shared/artifact.ts"
import { useArtifactPreview } from "../../lib/artifactPreview.ts"
import { m } from "../../paraglide/messages.js"
import { openArtifact } from "../../stores/artifacts.ts"
import { isNewArtifact, useSeenArtifacts } from "../../stores/seenArtifacts.ts"
import { useUi } from "../../stores/ui.ts"
import { ArtifactPreviewThumb } from "../ArtifactPreviewThumb.tsx"
import { ActivityTime } from "../SidebarThreadList.tsx"
import { Button } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"

const SHOWN = 20

export function ProjectArtifacts({ hostId, artifacts }: { hostId: string; artifacts: ReadonlyArray<Artifact> }) {
  const headingId = useId()
  if (artifacts.length === 0) return null
  return (
    <Collapsible defaultOpen render={<section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2" />}>
      <PanelSectionTrigger id={headingId} title={m.panel_tab_artifacts()} count={artifacts.length} />
      <CollapsibleContent>
        <ArtifactStrip hostId={hostId} artifacts={artifacts} labelledBy={headingId} />
      </CollapsibleContent>
    </Collapsible>
  )
}

export function PanelSectionTrigger({ id, title, count }: { id: string; title: string; count: number }) {
  return (
    <CollapsibleTrigger className="group/trigger flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded-md text-start text-xs text-muted-foreground transition-colors duration-150 ease-out outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none">
      <h3 id={id} className="min-w-0 truncate font-medium tabular-nums">
        {title} · {count}
      </h3>
      <ChevronDownIcon
        aria-hidden
        className="size-3.5 shrink-0 -rotate-90 transition-[rotate] duration-150 ease-out group-data-panel-open/trigger:rotate-0 motion-reduce:transition-none"
      />
    </CollapsibleTrigger>
  )
}

function useStripEdges() {
  const listRef = useRef<HTMLUListElement>(null)
  const [edges, setEdges] = useState({ start: true, end: true })
  useEffect(() => {
    const list = listRef.current
    if (list === null) return undefined
    const observer = new IntersectionObserver(
      (entries) =>
        setEdges((current) =>
          entries.reduce(
            (next, { target, isIntersecting }) => ({
              start: target === list.firstElementChild ? isIntersecting : next.start,
              end: target === list.lastElementChild ? isIntersecting : next.end,
            }),
            current,
          ),
        ),
      { root: list, threshold: 0.9 },
    )
    const observeEnds = () => {
      observer.disconnect()
      for (const end of new Set([list.firstElementChild, list.lastElementChild]))
        if (end !== null) observer.observe(end)
    }
    observeEnds()
    const mutations = new MutationObserver(observeEnds)
    mutations.observe(list, { childList: true })
    return () => {
      observer.disconnect()
      mutations.disconnect()
    }
  }, [])
  return { listRef, edges }
}

function ArtifactStrip({
  hostId,
  artifacts,
  labelledBy,
}: {
  hostId: string
  artifacts: ReadonlyArray<Artifact>
  labelledBy: string
}) {
  const { listRef, edges } = useStripEdges()
  const scroll = (direction: 1 | -1) =>
    listRef.current?.scrollBy({ left: direction * listRef.current.clientWidth * 0.8 })

  return (
    <div className="relative">
      <ul
        ref={listRef}
        aria-labelledby={labelledBy}
        className="-m-1 flex scrollbar-none gap-2 overflow-x-auto overscroll-x-contain p-1 motion-safe:scroll-smooth"
      >
        {artifacts.slice(0, SHOWN).map((artifact) => (
          <li key={artifact.id} className="w-32 shrink-0">
            <ArtifactTile hostId={hostId} artifact={artifact} />
          </li>
        ))}
        {artifacts.length > SHOWN && (
          <li className="flex shrink-0 items-center">
            <Button variant="ghost" size="sm" onClick={() => useUi.getState().showView(hostId, "artifacts")}>
              {m.project_artifacts_all({ count: artifacts.length })}
            </Button>
          </li>
        )}
      </ul>
      {!(edges.start && edges.end) && (
        <>
          <StripArrow direction={-1} atEnd={edges.start} onClick={() => scroll(-1)} />
          <StripArrow direction={1} atEnd={edges.end} onClick={() => scroll(1)} />
        </>
      )}
    </div>
  )
}

function StripArrow({ direction, atEnd, onClick }: { direction: 1 | -1; atEnd: boolean; onClick: () => void }) {
  const label = direction === 1 ? m.project_artifacts_next() : m.project_artifacts_previous()
  return (
    <Button
      variant="outline"
      size="icon-sm"
      aria-label={label}
      title={label}
      aria-disabled={atEnd}
      tabIndex={atEnd ? -1 : 0}
      onClick={atEnd ? undefined : onClick}
      className={cn(
        "absolute top-10 -translate-y-1/2 rounded-full bg-background shadow-sm dark:bg-background",
        direction === 1 ? "end-0" : "start-0",
        atEnd && "cursor-default opacity-0 not-hover:pointer-events-none focus-visible:opacity-50",
      )}
    >
      {direction === 1 ? <ChevronRightIcon aria-hidden /> : <ChevronLeftIcon aria-hidden />}
    </Button>
  )
}

function ArtifactTile({ hostId, artifact }: { hostId: string; artifact: Artifact }) {
  const preview = useArtifactPreview(hostId, artifact)
  const unseen = useSeenArtifacts((seen) => isNewArtifact(artifact, seen))
  return (
    <button
      type="button"
      onClick={() => openArtifact(hostId, artifact.id, artifact.threadId ?? null)}
      className="group/card flex w-full min-w-0 flex-col gap-1.5 rounded-lg text-start pressable outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="relative block w-full">
        <ArtifactPreviewThumb
          kind={artifactKindOf(artifact)}
          variant="card"
          preview={AsyncResult.getOrElse(preview, () => null)}
          loading={AsyncResult.isInitial(preview)}
        />
        {unseen && (
          <span className="absolute start-1.5 top-1.5 rounded-full bg-primary px-1.5 py-0.5 text-2xs font-medium text-primary-foreground">
            {m.artifact_unseen()}
          </span>
        )}
      </span>
      <span className="flex w-full min-w-0 flex-col px-0.5">
        <span dir="auto" title={artifact.title} className="truncate text-xs font-medium text-artifact-title">
          {artifact.title}
        </span>
        <span className="text-2xs text-muted-foreground">
          <ActivityTime updatedAt={artifact.updatedAt} snoozedUntil={null} />
        </span>
      </span>
    </button>
  )
}
