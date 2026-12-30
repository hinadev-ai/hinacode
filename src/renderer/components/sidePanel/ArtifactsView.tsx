// oxlint-disable jsx-a11y/prefer-tag-over-role -- the virtual list puts its own divs between the list and its items, where ul and li would not be valid.
import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { LegendList } from "@legendapp/list/react"
import { useNavigate } from "@tanstack/react-router"
import { Effect } from "effect"
import { AsyncResult, AtomRegistry } from "effect/reactivity"
import {
  type KeyboardEvent,
  lazy,
  startTransition,
  useContext,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react"
import { RiDownload2Line } from "react-icons/ri"
import { toast } from "sonner"
import { type Artifact, type ArtifactExportRequest, type ArtifactKind, isDocument } from "../../../shared/artifact.ts"
import type { Thread } from "../../../shared/domain.ts"
import { artifactMention } from "../../../shared/mentions.ts"
import { useTheme } from "../../lib/appearance.ts"
import { environmentName, useClouds, useThreadEnvironment } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { rootFontSize } from "../../lib/panelLayout.ts"
import { formatRelativeTime } from "../../lib/relativeTime.ts"
import { useArtifactTheme } from "../../lib/artifactTheme.ts"
import { artifactPreviewAtom, artifactsAtom, callPromise, relayAccountAtom } from "../../lib/rpc.ts"
import { useClientSettings } from "../../lib/settings.ts"
import { useNow } from "../../lib/useNow.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { getLocale } from "../../paraglide/runtime.js"
import { useArtifacts } from "../../stores/artifacts.ts"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  AtIcon,
  CloseIcon,
  CopyIcon,
  FileTextIcon,
  FlowIcon,
  ImportIcon,
  PlusIcon,
  SearchIcon,
  TableIcon,
  TrashIcon,
} from "@hinacode/icons"
import { useDrafts } from "../../stores/drafts.ts"
import { useThreads } from "../../stores/threads.ts"
import { ArtifactPreviewThumb } from "../ArtifactPreviewThumb.tsx"
import { Button } from "../ui/button.tsx"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../ui/context-menu.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
import { SkeletonList } from "../ui/skeleton.tsx"
import { liveDocument, liveDocumentKey } from "../documentEditor/liveDocuments.ts"
import { liveSheet, liveSheetKey } from "../sheet/liveSheets.ts"
import { Section, ViewBody } from "./Section.tsx"
import { ArtifactKindIcon } from "./ArtifactKindIcon.tsx"
import { ArtifactPageView } from "./ArtifactPageView.tsx"
import { ArtifactSharePopover } from "./ArtifactSharePopover.tsx"
import { inBrowser } from "../../lib/runtime.ts"

const DocumentView = lazy(() =>
  import("../documentEditor/DocumentView.tsx").then((module) => ({ default: module.DocumentView })),
)

const WhiteboardView = lazy(() =>
  import("../whiteboard/WhiteboardView.tsx").then((module) => ({ default: module.WhiteboardView })),
)

const SheetView = lazy(() => import("../sheet/SheetView.tsx").then((module) => ({ default: module.SheetView })))

const noArtifacts: ReadonlyArray<Artifact> = []

type ArtifactKindFilter = "all" | ArtifactKind

const artifactKindOf = (artifact: Artifact): ArtifactKind => artifact.kind ?? "page"

function useSelectedArtifact(threadId: string) {
  const id = useArtifacts((state) => state.selected[threadId])
  const artifacts = AsyncResult.getOrElse(useAtomValue(artifactsAtom), () => noArtifacts)
  return artifacts.find((artifact) => artifact.id === id)
}

const mentionInThread = (threadId: string, artifact: Artifact) => {
  useDrafts.getState().appendText(threadId, artifactMention(artifact.id))
  toast(m.artifacts_mentioned({ title: `@${artifact.title}` }))
}

const copyMention = (artifact: Artifact) =>
  navigator.clipboard.writeText(artifactMention(artifact.id)).then(() => toast(m.common_copied()))

const useReadableByAgent = (threadId: string, artifact: Artifact | undefined) =>
  (artifact?.environmentId ?? null) === useThreadEnvironment(threadId)

export function ArtifactsHeader({ thread }: { thread: Thread }) {
  const selected = useSelectedArtifact(thread.id)
  const select = useArtifacts((state) => state.select)
  const readable = useReadableByAgent(thread.id, selected)
  if (selected === undefined) return <h2 className="truncate pl-2 text-sm font-medium">{m.panel_tab_artifacts()}</h2>
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={m.artifacts_back()}
        title={m.artifacts_back()}
        action={() => select(thread.id, null)}
      >
        <ArrowLeftIcon aria-hidden />
      </Button>
      <ArtifactTitle key={`${selected.environmentId ?? ""}:${selected.id}`} artifact={selected} />
      <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
        {m.artifacts_version({ version: selected.version })}
      </span>
      <span className="flex-1" />
      {readable && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.artifacts_mention()}
          title={m.artifacts_mention()}
          action={() => mentionInThread(thread.id, selected)}
        >
          <AtIcon aria-hidden />
        </Button>
      )}
      {!inBrowser() && <ArtifactSharePopover artifact={selected} />}
      {!inBrowser() && exportable(selected) && <ExportMenu artifact={selected} />}
    </div>
  )
}

const refreshedArtifacts = (registry: AtomRegistry.AtomRegistry) => {
  registry.refresh(artifactsAtom)
  return Effect.runPromise(Effect.ignore(AtomRegistry.getResult(registry, artifactsAtom, { suspendOnWaiting: true })))
}

const focusOnMount = (element: HTMLElement | null) => element?.focus()

function ArtifactTitle({ artifact }: { artifact: Artifact }) {
  const registry = useContext(RegistryContext)
  const [editing, setEditing] = useState(false)
  const [refocus, setRefocus] = useState(false)
  const [renaming, startRenaming] = useTransition()
  const [title, showTitle] = useOptimistic(artifact.title)
  const hintId = useId()

  const finish = (next: { readonly title: string; readonly keyboard: boolean } | null) =>
    startRenaming(async () => {
      setEditing(false)
      setRefocus(next?.keyboard ?? true)
      const trimmed = next?.title.trim() ?? ""
      if (trimmed === "" || trimmed === artifact.title) return
      showTitle(trimmed)
      try {
        await callPromise(
          "artifacts.rename",
          { id: artifact.id, title: trimmed },
          { environment: artifact.environmentId },
        )
        await refreshedArtifacts(registry)
      } catch (cause) {
        toast.error(m.artifacts_rename_failed({ message: errorMessage(cause) }))
      }
    })

  if (editing && !renaming) return <TitleInput title={title} onDone={finish} />
  return (
    <h2 className="min-w-0">
      <button
        ref={refocus ? focusOnMount : undefined}
        type="button"
        title={m.artifacts_rename()}
        aria-describedby={hintId}
        aria-disabled={renaming || undefined}
        onClick={() => {
          if (!renaming) startRenaming(() => setEditing(true))
        }}
        className="block max-w-full cursor-text truncate rounded-md px-1.5 py-0.5 text-sm font-medium text-artifact-title outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 aria-disabled:cursor-default aria-disabled:hover:bg-transparent"
      >
        {title}
      </button>
      <span id={hintId} hidden>
        {m.artifacts_rename()}
      </span>
    </h2>
  )
}

const selectOnMount = (input: HTMLInputElement | null) => input?.select()

function TitleInput({
  title,
  onDone,
}: {
  title: string
  onDone: (next: { readonly title: string; readonly keyboard: boolean } | null) => void
}) {
  const [draft, setDraft] = useState(title)
  const byKeyboard = useRef(false)
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter") {
      event.preventDefault()
      byKeyboard.current = true
      event.currentTarget.blur()
    }
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      onDone(null)
    }
  }
  return (
    <input
      ref={selectOnMount}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() =>
        onDone(
          draft === title
            ? { title: "", keyboard: byKeyboard.current }
            : { title: draft, keyboard: byKeyboard.current },
        )
      }
      aria-label={m.artifacts_rename_label({ title })}
      className="field-sizing-content h-6 max-w-full min-w-24 rounded-md border border-input bg-transparent px-1.5 text-sm font-medium text-artifact-title outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
    />
  )
}

const exportable = (artifact: Artifact) => artifact.kind !== "whiteboard"

const exportArtifact = (request: ArtifactExportRequest) =>
  callPromise("artifacts.export", request)
    .then((path) => {
      if (path !== null) toast(m.artifacts_exported({ path }))
    })
    .catch((cause: unknown) => toast.error(m.artifacts_export_failed({ message: errorMessage(cause) })))

function ExportMenu({ artifact }: { artifact: Artifact }) {
  const theme = useArtifactTheme()
  const save = (format: "html" | "pdf") =>
    exportArtifact({ format, id: artifact.id, entry: artifact.entry, title: artifact.title, theme })
  const saveDocument = async (format: "document-pdf" | "document-markdown") => {
    const open = liveDocument(liveDocumentKey(artifact.environmentId, artifact.id))
    if (open === undefined) return toast.error(m.documents_export_not_ready())
    const body = format === "document-pdf" ? await open.html() : open.markdown()
    return exportArtifact({ format, title: artifact.title, theme, body })
  }
  const saveSheet = async (format: "sheet-xlsx" | "sheet-csv") => {
    const open = liveSheet(liveSheetKey(artifact.environmentId, artifact.id))
    const openTabId = open?.activeTabId()
    const loaded =
      open === undefined
        ? await callPromise("artifacts.readSheet", { id: artifact.id }, { environment: artifact.environmentId }).catch(
            (cause: unknown) => void toast.error(m.artifacts_export_failed({ message: errorMessage(cause) })),
          )
        : undefined
    const workbook = (await open?.workbook()) ?? loaded?.workbook
    if (workbook === undefined) return
    const tabId = openTabId ?? workbook.activeTab
    return exportArtifact(
      format === "sheet-xlsx"
        ? { format, title: artifact.title, workbook }
        : { format, title: artifact.title, workbook, ...(tabId === undefined ? {} : { tabId }) },
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label={m.artifacts_export()} title={m.artifacts_export()} />
        }
      >
        <RiDownload2Line aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {isDocument(artifact) ? (
          <>
            <DropdownMenuItem onClick={() => void saveDocument("document-markdown")}>
              {m.artifacts_export_markdown()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void saveDocument("document-pdf")}>
              {m.artifacts_export_pdf()}
            </DropdownMenuItem>
          </>
        ) : artifact.kind === "sheet" ? (
          <>
            <DropdownMenuItem onClick={() => void saveSheet("sheet-xlsx")}>
              {m.artifacts_export_xlsx()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void saveSheet("sheet-csv")}>{m.artifacts_export_csv()}</DropdownMenuItem>
          </>
        ) : (
          <>
            <DropdownMenuItem onClick={() => void save("html")}>{m.artifacts_export_html()}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => void save("pdf")}>{m.artifacts_export_pdf()}</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function ArtifactsView({ thread }: { thread: Thread }) {
  const selected = useSelectedArtifact(thread.id)
  const open = selected !== undefined
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div inert={open} className={cn("flex min-h-0 flex-1 flex-col", open && "invisible absolute inset-0")}>
        <ArtifactList threadId={thread.id} />
      </div>
      {open && (
        <ArtifactDetail
          key={`${selected.environmentId ?? ""}:${selected.id}`}
          threadId={thread.id}
          artifact={selected}
        />
      )}
    </div>
  )
}

function ArtifactDetail({ threadId, artifact }: { threadId: string; artifact: Artifact }) {
  const theme = useArtifactTheme()
  if (artifact.kind === "whiteboard") return <WhiteboardView threadId={threadId} artifact={artifact} />
  if (artifact.kind === "sheet") return <SheetView threadId={threadId} artifact={artifact} />
  if (isDocument(artifact)) return <DocumentView threadId={threadId} artifact={artifact} />
  return <ArtifactPageView threadId={threadId} artifact={artifact} theme={theme} />
}

const FILTER_OPTIONS: ReadonlyArray<readonly [ArtifactKindFilter, () => string]> = [
  ["all", m.artifacts_filter_all],
  ["page", m.artifacts_filter_page],
  ["document", m.artifacts_filter_document],
  ["whiteboard", m.artifacts_filter_whiteboard],
  ["sheet", m.artifacts_filter_sheet],
]

function ArtifactList({ threadId }: { threadId: string }) {
  const artifacts = useAtomValue(artifactsAtom)
  const refresh = useAtomRefresh(artifactsAtom)
  const [filter, setFilter] = useState<ArtifactKindFilter>("all")
  const [query, setQuery] = useState("")
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())
  const threadsById = useThreads((state) => state.byId)

  const failed = (message: string) => (
    <div role="alert" className="flex items-center gap-2">
      <p className="min-w-0 flex-1 text-xs wrap-anywhere text-destructive">{m.artifacts_failed({ message })}</p>
      <Button variant="outline" size="xs" onClick={refresh}>
        {m.sidebar_retry()}
      </Button>
    </div>
  )

  const content = AsyncResult.builder(artifacts)
    .onInitial(() => <SkeletonList label={m.artifacts_loading()} rows={3} rowClassName="h-32" />)
    .onSuccess((list) => {
      const presentKinds = new Set(list.map(artifactKindOf))
      const showFilters = presentKinds.size > 1
      const activeFilter = filter === "all" || presentKinds.has(filter) ? filter : "all"
      const showSearch = list.length > 3 || query !== ""
      const filtered = list.filter((artifact) => {
        if (activeFilter !== "all" && artifactKindOf(artifact) !== activeFilter) return false
        if (deferredQuery === "") return true
        const originTitle = artifact.threadId === undefined ? "" : (threadsById[artifact.threadId]?.title ?? "")
        return artifact.title.toLowerCase().includes(deferredQuery) || originTitle.toLowerCase().includes(deferredQuery)
      })
      const mine = filtered.filter((artifact) => artifact.threadId === threadId)
      const others = filtered.filter((artifact) => artifact.threadId !== threadId)
      const hasCriteria = activeFilter !== "all" || deferredQuery !== ""

      return (
        <div className="@container flex flex-col gap-5">
          {(showSearch || showFilters) && (
            <div className="flex flex-col gap-2">
              {showSearch && (
                <div className="relative flex items-center">
                  <SearchIcon
                    aria-hidden
                    className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
                  />
                  <input
                    ref={searchInput}
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={m.artifacts_search_placeholder()}
                    aria-label={m.artifacts_search_placeholder()}
                    className="h-7.5 w-full rounded-md border border-input bg-transparent py-1 pr-7 pl-8 text-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 [&::-webkit-search-cancel-button]:hidden"
                  />
                  {query !== "" && (
                    <button
                      type="button"
                      aria-label={m.artifacts_search_clear()}
                      onClick={() => {
                        startTransition(() => setQuery(""))
                        searchInput.current?.focus()
                      }}
                      className="absolute right-1.5 flex size-5 items-center justify-center rounded text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <CloseIcon aria-hidden className="size-3.5" />
                    </button>
                  )}
                </div>
              )}
              {showFilters && (
                <fieldset aria-label={m.artifacts_filter_label()} className="flex flex-wrap gap-1">
                  {FILTER_OPTIONS.filter(([value]) => value === "all" || presentKinds.has(value)).map(
                    ([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={activeFilter === value}
                        onClick={() => startTransition(() => setFilter(value))}
                        className={cn(
                          "rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          activeFilter === value
                            ? "bg-foreground text-background"
                            : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        {label()}
                      </button>
                    ),
                  )}
                </fieldset>
              )}
            </div>
          )}

          {hasCriteria && filtered.length === 0 ? (
            <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-border p-4">
              <p className="text-xs text-muted-foreground">{m.artifacts_search_empty()}</p>
              <Button
                variant="outline"
                size="xs"
                action={() => {
                  setFilter("all")
                  setQuery("")
                }}
              >
                {m.artifacts_search_clear()}
              </Button>
            </div>
          ) : (
            <>
              <Section title={m.artifacts_this_thread()} action={<NewArtifactMenu threadId={threadId} />}>
                {mine.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{m.artifacts_this_thread_empty()}</p>
                ) : (
                  <ArtifactRows
                    label={m.artifacts_this_thread()}
                    threadId={threadId}
                    artifacts={mine}
                    viewport={viewport}
                  />
                )}
              </Section>
              {others.length > 0 && (
                <Section title={m.artifacts_other_threads()}>
                  <ArtifactRows
                    label={m.artifacts_other_threads()}
                    threadId={threadId}
                    artifacts={others}
                    viewport={viewport}
                  />
                </Section>
              )}
            </>
          )}
        </div>
      )
    })
    .onError((error) => failed(errorMessage(error)))
    .orElse(() => failed(""))

  return <ViewBody viewportRef={setViewport}>{content}</ViewBody>
}

function NewArtifactMenu({ threadId }: { threadId: string }) {
  const registry = useContext(RegistryContext)
  const select = useArtifacts((state) => state.select)
  const create = async (created: Promise<Artifact>, failed: (input: { message: string }) => string) => {
    try {
      const artifact = await created
      await refreshedArtifacts(registry)
      select(threadId, artifact.id)
    } catch (cause) {
      toast.error(failed({ message: errorMessage(cause) }))
    }
  }
  const createDocument = () =>
    create(
      callPromise("artifacts.createDocument", { threadId, title: m.documents_untitled() }),
      m.documents_create_failed,
    )
  const createWhiteboard = () =>
    create(
      callPromise("artifacts.createWhiteboard", { threadId, title: m.whiteboard_untitled() }),
      m.whiteboard_create_failed,
    )
  const createSheet = () =>
    create(callPromise("artifacts.createSheet", { threadId, title: m.sheet_untitled() }), m.sheet_create_failed)
  const importSheet = async () => {
    try {
      const paths = await callPromise("dialog.pickFiles", undefined)
      const path = paths.find((candidate) => /\.(?:xlsx|csv)$/i.test(candidate))
      if (path === undefined) return
      await create(callPromise("artifacts.importSheet", { threadId, source: { path } }), m.sheet_import_failed)
    } catch (cause) {
      toast.error(m.sheet_import_failed({ message: errorMessage(cause) }))
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="xs" />}>
        <PlusIcon aria-hidden />
        {m.artifacts_new()}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => void createDocument()}>
          <FileTextIcon aria-hidden />
          {m.artifacts_new_document()}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void createWhiteboard()}>
          <FlowIcon aria-hidden />
          {m.artifacts_new_whiteboard()}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void createSheet()}>
          <TableIcon aria-hidden />
          {m.artifacts_new_sheet()}
        </DropdownMenuItem>
        {!inBrowser() && (
          <DropdownMenuItem onClick={() => void importSheet()}>
            <ImportIcon aria-hidden />
            {m.artifacts_import_sheet()}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const artifactKey = (artifact: Artifact) => `${artifact.environmentId ?? ""}:${artifact.id}`

const ESTIMATED_CARD_HEIGHT = 300
const CARD_GAP = 12
const TWO_COLUMNS_MIN_WIDTH_REM = 28

function useColumns(list: HTMLElement | null) {
  const [columns, setColumns] = useState(1)
  useLayoutEffect(() => {
    if (list === null) return
    const measure = () => setColumns(list.offsetWidth >= TWO_COLUMNS_MIN_WIDTH_REM * rootFontSize() ? 2 : 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => observer.disconnect()
  }, [list])
  return columns
}

// FIXME: LegendList puts its DOM in order only 500 ms after a scroll, so until then Tab would skip cards
const tabToNextCard = (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== "Tab" || event.ctrlKey || event.altKey || event.metaKey) return
  const card = event.target instanceof Element ? event.target.closest("[role=listitem]") : null
  if (card === null) return
  const next = Number(card.getAttribute("aria-posinset")) + (event.shiftKey ? -1 : 1)
  if (next < 1 || next > Number(card.getAttribute("aria-setsize"))) return
  event.preventDefault()
  const list = event.currentTarget
  const focusNext = () => {
    const button = list.querySelector<HTMLElement>(`[aria-posinset="${next}"] > button`)
    button?.focus()
    return button !== null
  }
  if (focusNext()) return
  card.scrollIntoView({ block: "nearest" })
  requestAnimationFrame(() => requestAnimationFrame(focusNext))
}

function ArtifactRows({
  label,
  threadId,
  artifacts,
  viewport,
}: {
  label: string
  threadId: string
  artifacts: ReadonlyArray<Artifact>
  viewport: HTMLElement | null
}) {
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const columns = useColumns(list)
  const updatedAt = useRef<ReadonlyMap<string, string>>(new Map())
  useEffect(() => {
    updatedAt.current = new Map(artifacts.map((artifact) => [artifactKey(artifact), artifact.updatedAt]))
  }, [artifacts])
  const keptItsPlace = (artifact: Artifact) => updatedAt.current.get(artifactKey(artifact)) === artifact.updatedAt
  return (
    <div ref={setList}>
      <LegendList
        role="list"
        aria-label={label}
        onKeyDown={tabToNextCard}
        data={artifacts}
        keyExtractor={artifactKey}
        renderItem={({ item, index }) => (
          <div role="none" className="pb-3">
            <ArtifactRow
              threadId={threadId}
              artifact={item}
              position={index + 1}
              count={artifacts.length}
              sharesRow={columns > 1}
            />
          </div>
        )}
        extraData={columns}
        numColumns={columns}
        columnWrapperStyle={{ columnGap: CARD_GAP }}
        estimatedItemSize={ESTIMATED_CARD_HEIGHT}
        drawDistance={ESTIMATED_CARD_HEIGHT * 2}
        maintainVisibleContentPosition={{ data: true, shouldRestorePosition: keptItsPlace }}
        scrollElement={viewport}
        className={cn("-mb-3 scrollbar-gutter-auto", columns > 1 && "-mx-1.5")}
      />
    </div>
  )
}

const previewedRevisions = new WeakMap<ReturnType<typeof artifactPreviewAtom>, number>()

function useArtifactPreview(threadId: string, artifact: Artifact) {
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

function ArtifactRow({
  threadId,
  artifact,
  position,
  count,
  sharesRow,
}: {
  threadId: string
  artifact: Artifact
  position: number
  count: number
  sharesRow: boolean
}) {
  const select = useArtifacts((state) => state.select)
  const navigate = useNavigate()
  const origin = useThreads((state) =>
    artifact.threadId === undefined || artifact.threadId === threadId ? undefined : state.byId[artifact.threadId],
  )
  const clouds = useClouds()
  const readable = useReadableByAgent(threadId, artifact)
  const now = useNow()
  const updated = formatRelativeTime(artifact.updatedAt, now, getLocale())
  const signedIn = AsyncResult.getOrElse(useAtomValue(relayAccountAtom), () => null)?.state === "signedIn"
  const previewResult = useArtifactPreview(threadId, artifact)
  const preview = AsyncResult.getOrElse(previewResult, () => null)
  const previewLoading = AsyncResult.isInitial(previewResult)
  const kind = artifactKindOf(artifact)
  const summary =
    preview?.kind === "page"
      ? preview.summary
      : preview?.kind === "document"
        ? preview.outline.lede
        : preview?.kind === "sheet"
          ? preview.tabs.map((tab) => tab.name).join(", ") || null
          : null

  const remove = async () => {
    try {
      if (signedIn) await callPromise("artifactShares.stop", { artifactId: artifact.id })
      await callPromise("artifacts.delete", { id: artifact.id }, { environment: artifact.environmentId })
      toast(m.artifacts_deleted({ title: artifact.title }))
    } catch (cause) {
      toast.error(m.artifacts_delete_failed({ title: artifact.title, message: errorMessage(cause) }))
    }
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<div role="listitem" aria-posinset={position} aria-setsize={count} className="min-w-0" />}
      >
        <button
          type="button"
          onClick={() => select(threadId, artifact.id)}
          className="group/card flex size-full min-w-0 flex-col gap-2 rounded-xl border border-border bg-muted/30 p-2 text-start pressable outline-none hover:border-foreground/20 hover:bg-muted/60 hover:shadow-xs focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArtifactPreviewThumb kind={kind} variant="card" preview={preview} loading={previewLoading} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 px-1 pb-0.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <ArtifactKindIcon artifact={artifact} className="size-3.5 shrink-0 text-muted-foreground" />
              <span
                dir="auto"
                className="min-w-0 flex-1 truncate text-sm font-medium text-artifact-title"
                title={artifact.title}
              >
                {artifact.title}
              </span>
              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                {m.artifacts_version({ version: artifact.version })}
              </span>
            </span>
            {(summary !== null || sharesRow) && (
              <span dir="auto" className="line-clamp-1 text-xs text-muted-foreground">
                {summary ?? "\u00a0"}
              </span>
            )}
            <span className="mt-auto truncate pt-0.5 text-xs text-muted-foreground">
              {origin === undefined ? null : `${origin.title} · `}
              {artifact.environmentId === undefined
                ? updated
                : m.artifacts_updated_on({ time: updated, machine: environmentName(artifact.environmentId, clouds) })}
            </span>
          </span>
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {readable && (
          <DropdownMenuItem onClick={() => mentionInThread(threadId, artifact)}>
            <AtIcon aria-hidden />
            {m.artifacts_mention()}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => void copyMention(artifact)}>
          <CopyIcon aria-hidden />
          {m.artifacts_copy_mention()}
        </DropdownMenuItem>
        {origin !== undefined && (
          <DropdownMenuItem onClick={() => void navigate({ to: "/thread/$threadId", params: { threadId: origin.id } })}>
            <ArrowRightIcon aria-hidden />
            {m.artifacts_go_to_thread()}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem variant="destructive" onClick={() => void remove()}>
          <TrashIcon aria-hidden />
          {m.artifacts_delete()}
        </DropdownMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
