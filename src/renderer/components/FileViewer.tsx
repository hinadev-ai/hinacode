import { useAtomRefresh, useAtomSuspense } from "@effect/atom-react"
import { DEFAULT_VIRTUAL_FILE_METRICS, DIFFS_TAG_NAME } from "@pierre/diffs"
import { Editor } from "@pierre/diffs/edit"
import { EditProvider, File, type LineAnnotation, Virtualizer } from "@pierre/diffs/react"
import { cn } from "cn"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  Suspense,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react"
import { flushSync } from "react-dom"
import { RiDownload2Line } from "react-icons/ri"
import { toast } from "sonner"
import { useTheme } from "../lib/appearance.ts"
import { projectFileUrl } from "../../shared/channels.ts"
import { errorMessage, toastError } from "../lib/errorMessage.ts"
import { type FilePreview, hasSource, previewOf } from "../lib/filePreview.ts"
import { callPromise, fileContentAtom, onPushEvent, RpcError } from "../lib/rpc.ts"
import { useClientSettings } from "../lib/settings.ts"
import { m } from "../paraglide/messages.js"
import { linesAround } from "../lib/patchLines.ts"
import { emptyDraft, type LineComment, useDrafts } from "../stores/drafts.ts"
import { emptyTree, isMissing, parentOf, useExplorer } from "../stores/explorer.ts"
import { type FileSurface, selectThreadTabs, usePanelTabs } from "../stores/panelTabs.ts"
import { CopyButton } from "./CopyButton.tsx"
import { FilePath } from "./FilePatch.tsx"
import { LineCommentCard, LineCommentForm } from "./LineComment.tsx"
import { Markdown } from "./Markdown.tsx"
import { Button } from "./ui/button.tsx"
import { CloseIcon, FileDiffIcon, UploadIcon } from "@hinacode/icons"
import { resourceUrl, servedSandbox } from "../lib/resourceUrl.ts"
import { inBrowser } from "../lib/runtime.ts"
import { focusSidePanel, requestClose, surfacePanelId, surfaceTabId } from "./sidePanel/surfaces.ts"
import "../lib/codeThemes.ts"

interface FileViewerProps {
  readonly threadId: string
  readonly surface: FileSurface
  readonly onEscape: () => void
  readonly onShowChanges?: () => void
  readonly onDownload?: (root: string, path: string) => Promise<void>
  readonly onSend?: (path: string) => void
}

type FileBodyProps = Omit<FileViewerProps, "onEscape">

const SETTLE_FRAMES = 30
const MARK_MS = 1500
const LINE_HEIGHT = DEFAULT_VIRTUAL_FILE_METRICS.lineHeight

const updateFile = (threadId: string, id: string, patch: Partial<Pick<FileSurface, "view" | "revealLine">>) =>
  usePanelTabs
    .getState()
    .update(threadId, id, (surface) => (surface.kind === "file" ? { ...surface, ...patch } : surface))

const pendingReveal = (threadId: string, id: string) => {
  const surface = selectThreadTabs(threadId)(usePanelTabs.getState()).tabs.find((each) => each.id === id)
  return surface?.kind === "file" && surface.revealLine !== null
}

const everyFrame = (attempt: (last: boolean) => boolean) => {
  let frame = 0
  let tries = 0
  const step = () => {
    tries++
    if (!attempt(tries === SETTLE_FRAMES) && tries < SETTLE_FRAMES) frame = requestAnimationFrame(step)
  }
  frame = requestAnimationFrame(step)
  return () => cancelAnimationFrame(frame)
}

const scrollTops = new Map<string, number>()

const scrollKey = (threadId: string, surface: FileSurface) => JSON.stringify([threadId, surface.id, surface.view])

const USER_SCROLL_EVENTS = ["wheel", "pointerdown", "keydown"] as const

const self = (ref: RefObject<HTMLElement | null>) => ref.current
const virtualizerRoot = (ref: RefObject<HTMLElement | null>) => ref.current?.firstElementChild as HTMLElement | null

function useScrollMemory(
  threadId: string,
  surface: FileSurface,
  ref: RefObject<HTMLElement | null>,
  ready: boolean,
  scroller = self,
) {
  const key = scrollKey(threadId, surface)
  const surfaceId = surface.id
  useEffect(() => {
    const element = scroller(ref)
    if (!ready || !element) return
    const saved = scrollTops.get(key)
    const stopRestoring =
      saved === undefined || pendingReveal(threadId, surfaceId)
        ? () => undefined
        : everyFrame((last) => {
            if (!last && element.scrollHeight - element.clientHeight < saved) return false
            element.scrollTop = saved
            return true
          })
    const save = () => scrollTops.set(key, element.scrollTop)
    element.addEventListener("scroll", save, { passive: true })
    for (const type of USER_SCROLL_EVENTS) element.addEventListener(type, stopRestoring, { once: true, passive: true })
    return () => {
      stopRestoring()
      element.removeEventListener("scroll", save)
      for (const type of USER_SCROLL_EVENTS) element.removeEventListener(type, stopRestoring)
    }
  }, [threadId, surfaceId, key, ref, ready, scroller])
}

const createEditor = <EType extends "file" | "file-diff", LAnnotation, Caret>(
  type: EType,
  options: ConstructorParameters<typeof Editor<EType, LAnnotation, Caret>>[1],
  editStateKey?: string,
) => new Editor<EType, LAnnotation, Caret>(type, options, editStateKey)

export function FileViewer({ threadId, surface, onEscape, onShowChanges, onDownload, onSend }: FileViewerProps) {
  const deferred = useDeferredValue(surface)
  const shown = deferred.id === surface.id ? surface : deferred

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    onEscape()
    event.stopPropagation()
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape bubbles up from the buttons and the editor.
    <section
      id={surfacePanelId(threadId, "files")}
      role="tabpanel"
      aria-labelledby={surfaceTabId(threadId, surface.id)}
      onKeyDown={onKeyDown}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div
        className={cn("flex min-h-0 flex-1 flex-col transition-opacity", shown !== surface && "opacity-60 delay-150")}
      >
        <FileBody
          key={shown.id}
          threadId={threadId}
          surface={shown}
          onShowChanges={shown === surface ? onShowChanges : undefined}
          onDownload={onDownload}
          onSend={onSend}
        />
      </div>
    </section>
  )
}

function FileBody({ threadId, surface, onShowChanges, onDownload, onSend }: FileBodyProps) {
  const { root, path } = surface
  const download = onDownload && (() => onDownload(root, path))
  const send = onSend && (() => onSend(path))
  const close = () => {
    flushSync(() => requestClose(threadId, [surface.id]))
    if (usePanelTabs.getState().closeRequest === null) focusSidePanel()
  }
  const preview = previewOf(path)
  const rendered = preview !== null && surface.view === "rendered"
  const ignoredReveal = rendered && surface.revealLine !== null

  useEffect(() => {
    if (ignoredReveal) updateFile(threadId, surface.id, { revealLine: null })
  }, [ignoredReveal, threadId, surface.id])

  if (rendered) {
    return (
      <>
        <ViewerHeader path={path} onClose={close} onShowChanges={onShowChanges} onDownload={download} onSend={send}>
          {hasSource(preview) && (
            <Button variant="ghost" size="xs" onClick={() => updateFile(threadId, surface.id, { view: "source" })}>
              {m.viewer_source()}
            </Button>
          )}
        </ViewerHeader>
        {preview === "markdown" ? (
          <Suspense fallback={<Note text={m.viewer_loading()} className="animate-reveal" />}>
            <MarkdownPreview threadId={threadId} surface={surface} />
          </Suspense>
        ) : (
          <FilePreviewPane preview={preview} root={root} path={path} />
        )}
      </>
    )
  }

  const backToPreview = preview !== null && (
    <Button variant="ghost" size="xs" onClick={() => updateFile(threadId, surface.id, { view: "rendered" })}>
      {m.viewer_preview()}
    </Button>
  )
  return (
    <EditProvider createEditor={createEditor}>
      <Suspense
        fallback={
          <>
            <ViewerHeader
              path={path}
              onClose={close}
              onShowChanges={onShowChanges}
              onDownload={download}
              onSend={send}
            />
            <Note text={m.viewer_loading()} className="animate-reveal" />
          </>
        }
      >
        <FileContent
          threadId={threadId}
          surface={surface}
          onClose={close}
          onShowChanges={onShowChanges}
          onDownload={onDownload}
          onSend={onSend}
          headerActions={backToPreview}
        />
      </Suspense>
    </EditProvider>
  )
}

function FilePreviewPane({ preview, root, path }: { preview: FilePreview; root: string; path: string }) {
  const [version, setVersion] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(
    () =>
      onPushEvent((event) => {
        if (event.type !== "fs.changed" || event.root !== root || event.path !== parentOf(path)) return
        setVersion((current) => current + 1)
        setFailed(false)
      }),
    [root, path],
  )

  if (failed) return <Note text={m.viewer_preview_failed()} />
  const src = resourceUrl(`${projectFileUrl(root, path)}?v=${version}`)
  const fail = () => setFailed(true)
  const dragOut = (event: DragEvent) => {
    if (inBrowser()) return
    event.preventDefault()
    callPromise("shell.dragFile", { root, path }).catch(toastError)
  }

  if (preview === "html") {
    return (
      <iframe
        src={src}
        title={path}
        sandbox={servedSandbox()}
        referrerPolicy="no-referrer"
        className="min-h-0 flex-1 border-0 bg-white"
      />
    )
  }
  return (
    <div className="flex min-h-0 flex-1 scrollbar-gutter-both items-center justify-center overflow-auto p-4">
      {preview === "video" ? (
        // oxlint-disable-next-line jsx-a11y/media-has-caption
        <video src={src} controls aria-label={path} onError={fail} className="max-h-full max-w-full" />
      ) : preview === "audio" ? (
        // oxlint-disable-next-line jsx-a11y/media-has-caption
        <audio src={src} controls aria-label={path} onError={fail} className="w-full max-w-md" />
      ) : (
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- dragging the image out hands its file to the OS.
        <img
          src={src}
          alt={path}
          onError={fail}
          onDragStart={dragOut}
          className="max-h-full max-w-full bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-size-[16px_16px] object-contain"
        />
      )}
    </div>
  )
}

function MarkdownPreview({ threadId, surface }: { threadId: string; surface: FileSurface }) {
  const { root, path } = surface
  const contentAtom = fileContentAtom(JSON.stringify([root, path]))
  const content = useAtomSuspense(contentAtom, { includeFailure: true })
  const reload = useAtomRefresh(contentAtom)
  const scrollerRef = useRef<HTMLDivElement>(null)
  useScrollMemory(threadId, surface, scrollerRef, AsyncResult.isSuccess(content))

  useEffect(
    () =>
      onPushEvent((event) => {
        if (event.type === "fs.changed" && event.root === root && event.path === parentOf(path)) reload()
      }),
    [reload, root, path],
  )

  if (AsyncResult.isFailure(content)) return <ReadFailure root={root} path={path} cause={content.cause} />
  return (
    <div ref={scrollerRef} className="min-h-0 flex-1 scrollbar-gutter-stable overflow-auto">
      {content.value.truncated && <Note text={m.viewer_truncated()} />}
      <article className="mx-auto max-w-3xl px-6 py-4">
        <Markdown text={content.value.content} baseUrl={projectFileUrl(root, path)} className="prose-sm" />
      </article>
    </div>
  )
}

interface ViewerHeaderProps {
  readonly path: string
  readonly onClose: () => void
  readonly onShowChanges: (() => void) | undefined
  readonly onDownload: (() => Promise<void>) | undefined
  readonly onSend: (() => void) | undefined
  readonly children?: ReactNode
}

function ViewerHeader({ path, onClose, onShowChanges, onDownload, onSend, children }: ViewerHeaderProps) {
  return (
    <header className="flex h-8 shrink-0 items-center gap-1 border-b border-border pr-2 pl-3">
      <FilePath path={path} className="flex-1 text-xs" />
      {children}
      {onShowChanges && (
        <Button variant="ghost" size="xs" onClick={onShowChanges}>
          <FileDiffIcon aria-hidden />
          {m.explorer_show_changes()}
        </Button>
      )}
      {onDownload && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.explorer_download()}
          title={m.explorer_download()}
          action={onDownload}
        >
          <RiDownload2Line aria-hidden />
        </Button>
      )}
      {onSend && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.send_files_action()}
          title={m.send_files_action()}
          onClick={onSend}
        >
          <UploadIcon aria-hidden />
        </Button>
      )}
      <CopyButton value={path} label={m.explorer_copy_path()} size="icon-xs" />
      <Button variant="ghost" size="icon-xs" aria-label={m.viewer_close()} title={m.viewer_close()} onClick={onClose}>
        <CloseIcon aria-hidden />
      </Button>
    </header>
  )
}

type CommentForm =
  | { readonly kind: "new"; readonly startLine: number; readonly endLine: number }
  | { readonly kind: "edit"; readonly commentId: string }

type Annotation = { readonly kind: "comment"; readonly comment: LineComment } | Extract<CommentForm, { kind: "new" }>

const MAX_HIGHLIGHT_CHARS = 256 * 1024

// FIXME: the editor hides ANSI codes but still counts them, so the caret lands off and such a log stays read-only
const isAnsiLog = (path: string, text: string) => path.endsWith(".log") && text.includes("\x1b[")

const linesOf = (text: string, startLine: number, endLine: number) =>
  text
    .split("\n")
    .slice(startLine - 1, endLine)
    .join("\n")

interface FileContentProps extends FileBodyProps {
  readonly onClose: () => void
  readonly headerActions: ReactNode
}

function FileContent({
  threadId,
  surface,
  onClose,
  onShowChanges,
  onDownload,
  onSend,
  headerActions,
}: FileContentProps) {
  const { root, path } = surface
  const download = onDownload && (() => onDownload(root, path))
  const send = onSend && (() => onSend(path))
  const contentAtom = fileContentAtom(JSON.stringify([root, path]))
  const content = useAtomSuspense(contentAtom, { includeFailure: true })
  const reload = useAtomRefresh(contentAtom)
  const theme = useTheme(useClientSettings().appearance.theme)
  const base = useExplorer((state) => (state.byRoot[root] ?? emptyTree).unsaved[path])
  const setUnsaved = useExplorer((state) => state.setUnsaved)
  const allComments = useDrafts((state) => (state.byThreadId[threadId] ?? emptyDraft).comments)
  const [form, setForm] = useState<CommentForm | null>(null)
  const [saved, setSaved] = useState<{ over: string; text: string } | null>(null)
  const [isSaving, startSaving] = useTransition()
  const [editingOver, setEditingOver] = useState<string | null>(null)
  const editorRef = useRef<Editor<"file", Annotation> | null>(null)
  const codeRef = useRef<HTMLDivElement>(null)
  const showsCode = AsyncResult.isSuccess(content) && !content.value.binary
  useScrollMemory(threadId, surface, codeRef, showsCode, virtualizerRoot)
  const marked = useRevealLine(threadId, surface, codeRef, showsCode)

  useEffect(
    () =>
      onPushEvent((event) => {
        if (event.type === "fs.changed" && event.root === root && event.path === parentOf(path)) reload()
      }),
    [reload, root, path],
  )

  if (AsyncResult.isFailure(content)) {
    return (
      <>
        <ViewerHeader path={path} onClose={onClose} onShowChanges={onShowChanges} onDownload={download} onSend={send}>
          {headerActions}
        </ViewerHeader>
        <ReadFailure root={root} path={path} cause={content.cause} />
      </>
    )
  }
  const { content: disk, truncated, binary } = content.value
  if (binary) {
    return (
      <>
        <ViewerHeader path={path} onClose={onClose} onShowChanges={onShowChanges} onDownload={download} onSend={send}>
          {headerActions}
        </ViewerHeader>
        <Note text={m.viewer_binary()} />
      </>
    )
  }

  const shown = base ?? (saved?.over === disk ? saved.text : disk)
  const ansi = isAnsiLog(path, shown)
  const plain = shown.length > MAX_HIGHLIGHT_CHARS
  const editable = !truncated && !ansi
  const editing = editable && (base !== undefined || editingOver === disk)
  const changedOnDisk = base !== undefined && base !== disk
  const currentText = () => (editing ? editorRef.current?.getText() : undefined) ?? shown
  const startEditing = () => {
    if (editable && !editing) setEditingOver(disk)
  }

  const save = (expected: string | null) => {
    const text = currentText()
    startSaving(async () => {
      try {
        await callPromise("fs.write", { root, path, content: text, expected })
        setSaved({ over: disk, text })
        if (currentText() === text) setUnsaved(root, path, null)
        else setUnsaved(root, path, text)
        reload()
      } catch (cause) {
        if (cause instanceof RpcError && cause.tag === "FsWriteConflict") reload()
        else toast.error(m.viewer_save_failed({ path, message: errorMessage(cause) }))
      }
    })
  }

  const commentOnSelection = () => {
    const [selection] = editorRef.current?.getViewState().selections ?? []
    if (selection) setForm({ kind: "new", startLine: selection.start.line + 1, endLine: selection.end.line + 1 })
  }

  const closeForm = () => {
    setForm(null)
    editorRef.current?.focus()
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey) return
    // FIXME: with Alt held, macOS reports the composed character as `key`
    if (event.altKey && event.code === "KeyC") {
      event.preventDefault()
      commentOnSelection()
    } else if (!event.altKey && event.key === "s") {
      event.preventDefault()
      if (base !== undefined && !changedOnDisk) save(base)
    }
  }

  const comments = allComments.filter((comment) => comment.path === path && comment.side === undefined)
  const annotations: Array<LineAnnotation<Annotation>> = [
    ...comments.map((comment) => ({ lineNumber: comment.endLine, metadata: { kind: "comment" as const, comment } })),
    ...(form?.kind === "new" ? [{ lineNumber: form.endLine, metadata: form }] : []),
  ]

  const renderAnnotation = ({ metadata }: LineAnnotation<Annotation>) => {
    if (metadata.kind === "new") {
      return (
        <LineCommentForm
          place={{ path, startLine: metadata.startLine, endLine: metadata.endLine }}
          onSubmit={(body) => {
            useDrafts.getState().addComment(threadId, {
              id: crypto.randomUUID(),
              path,
              startLine: metadata.startLine,
              endLine: metadata.endLine,
              code: linesOf(currentText(), metadata.startLine, metadata.endLine),
              ...linesAround((line) => currentText().split("\n")[line - 1], metadata),
              body,
            })
            closeForm()
          }}
          onCancel={closeForm}
        />
      )
    }
    const { comment } = metadata
    if (form?.kind === "edit" && form.commentId === comment.id) {
      return (
        <LineCommentForm
          place={comment}
          initialBody={comment.body}
          onSubmit={(body) => {
            useDrafts.getState().updateComment(threadId, comment.id, body)
            closeForm()
          }}
          onCancel={closeForm}
        />
      )
    }
    return (
      <LineCommentCard
        comment={comment}
        onEdit={() => setForm({ kind: "edit", commentId: comment.id })}
        onDelete={() => useDrafts.getState().removeComment(threadId, comment.id)}
      />
    )
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- mod+s bubbles up from the editor.
    <div onKeyDown={onKeyDown} className="flex min-h-0 flex-1 flex-col">
      <ViewerHeader path={path} onClose={onClose} onShowChanges={onShowChanges} onDownload={download} onSend={send}>
        {headerActions}
        {base !== undefined && (
          <>
            <span className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
              <span aria-hidden className="size-1.5 rounded-full bg-foreground" />
              {m.viewer_unsaved()}
            </span>
            <Button
              variant="ghost"
              size="xs"
              disabled={isSaving || changedOnDisk}
              title={m.viewer_save_hint()}
              onClick={() => save(base)}
            >
              {m.viewer_save()}
            </Button>
          </>
        )}
      </ViewerHeader>
      {truncated && <Note text={m.viewer_truncated()} />}
      {plain && !truncated && <Note text={m.viewer_plain_text()} />}
      {changedOnDisk && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1">{m.viewer_changed_on_disk()}</span>
          <Button variant="outline" size="xs" disabled={isSaving} onClick={() => save(null)}>
            {m.viewer_overwrite()}
          </Button>
          <Button variant="ghost" size="xs" onClick={() => setUnsaved(root, path, null)}>
            {m.viewer_reload()}
          </Button>
        </div>
      )}
      <div ref={codeRef} onPointerEnter={startEditing} onFocus={startEditing} className="flex min-h-0 flex-1 flex-col">
        <Virtualizer className="min-h-0 flex-1 scrollbar-gutter-stable overflow-auto" contentClassName="text-xs">
          <File
            file={{ name: path, contents: shown, lang: ansi ? "ansi" : plain ? "text" : undefined }}
            edit={editing}
            editStateKey={JSON.stringify([root, path])}
            editorOptions={{
              onAttach: (editor) => {
                editorRef.current = editor
              },
            }}
            onEditChange={(event) => {
              const edited = event.file.contents !== shown
              if (edited === (base !== undefined)) return
              setUnsaved(root, path, edited ? shown : null)
              if (edited) usePanelTabs.getState().keepEverywhere(surface.id)
            }}
            lineAnnotations={annotations}
            selectedLines={
              form?.kind === "new"
                ? { start: form.startLine, end: form.endLine }
                : marked === null
                  ? null
                  : { start: marked, end: marked }
            }
            renderAnnotation={renderAnnotation}
            options={{
              theme: theme.codeTheme,
              themeType: theme.scheme,
              overflow: "scroll",
              disableFileHeader: true,
              enableGutterUtility: true,
              onGutterUtilityClick: ({ start, end }) => {
                setForm({ kind: "new", startLine: Math.min(start, end), endLine: Math.max(start, end) })
              },
            }}
          />
        </Virtualizer>
      </div>
    </div>
  )
}

function useRevealLine(threadId: string, surface: FileSurface, codeRef: RefObject<HTMLElement | null>, ready: boolean) {
  const [marked, setMarked] = useState<number | null>(null)
  const line = surface.revealLine
  const key = scrollKey(threadId, surface)

  useEffect(() => {
    const scroller = virtualizerRoot(codeRef)
    if (line === null || !ready || !scroller) return
    const finish = (found: boolean) => {
      if (found) setMarked(line)
      scrollTops.set(key, scroller.scrollTop)
      updateFile(threadId, surface.id, { revealLine: null })
      return true
    }
    return everyFrame((last) => {
      const row = scroller.querySelector(DIFFS_TAG_NAME)?.shadowRoot?.querySelector(`[data-line="${line}"]`)
      if (row) {
        const { top, height } = row.getBoundingClientRect()
        scroller.scrollTop += top - scroller.getBoundingClientRect().top - (scroller.clientHeight - height) / 2
        return finish(true)
      }
      if (last) return finish(false)
      scroller.scrollTop = (line - 1) * LINE_HEIGHT - scroller.clientHeight / 2
      return false
    })
  }, [threadId, surface.id, key, codeRef, line, ready])

  useEffect(() => {
    if (marked === null) return
    const timer = setTimeout(() => setMarked(null), MARK_MS)
    return () => clearTimeout(timer)
  }, [marked])

  return marked
}

function ReadFailure({ root, path, cause }: { root: string; path: string; cause: Cause.Cause<unknown> }) {
  const missing = useExplorer((state) => isMissing(state.byRoot[root] ?? emptyTree, path))
  if (missing) return <Note text={m.viewer_missing()} />
  return (
    <p role="alert" className="p-3 text-xs wrap-anywhere text-destructive">
      {m.viewer_failed({ message: errorMessage(Cause.squash(cause)) })}
    </p>
  )
}

function Note({ text, className }: { text: string; className?: string }) {
  return <p className={cn("shrink-0 px-3 py-2 text-xs text-muted-foreground", className)}>{text}</p>
}
