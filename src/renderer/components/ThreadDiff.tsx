import { useAtomSuspense } from "@effect/atom-react"
import { cn } from "cn"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { DiffLineAnnotation } from "@pierre/diffs"
import { useVirtualizer } from "@pierre/diffs/react"
import { type ComponentProps, Suspense, useDeferredValue, useEffect, useRef, useState } from "react"
import type { ChangesScope, Thread } from "../../shared/domain.ts"
import { useThreadChanges } from "../lib/threadChanges.ts"
import { isBinaryPatch, lineCounts } from "../lib/patch.ts"
import {
  annotationSide,
  commentLines,
  isOnPatch,
  type LineSelection,
  lineSelection,
  preferCurrentSide,
  rowShare,
} from "../lib/patchLines.ts"
import { threadChangesAtom } from "../lib/rpc.ts"
import { useThreadRoot } from "../lib/threadRoot.ts"
import { m } from "../paraglide/messages.js"
import {
  type ChangedFile,
  type CommentForm,
  opensByDefault,
  selectCommentForms,
  selectOpenPaths,
  useChanges,
} from "../stores/changes.ts"
import { emptyDraft, type LineComment, useDrafts } from "../stores/drafts.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import { ErrorNotice } from "./ErrorNotice.tsx"
import { openFileTab } from "./sidePanel/surfaces.ts"
import { DiffStyleContext, DiffStyleTabs, FileDiffRow, fileStatusMark } from "./FilePatch.tsx"
import { commentLocation, LineCommentCard, LineCommentForm } from "./LineComment.tsx"
import { LineCounts } from "./LineCounts.tsx"
import { useUi } from "../stores/ui.ts"
import { Button } from "./ui/button.tsx"
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs.tsx"
import { CollapseIcon, ExpandIcon, FileTextIcon, RefreshIcon } from "@hinacode/icons"

interface FileDiff {
  readonly patch: string
  readonly added: number
  readonly removed: number
  readonly binary: boolean
}

const unquoteGitPath = (raw: string) =>
  raw.startsWith('"') && raw.endsWith('"')
    ? raw
        .slice(1, -1)
        .replace(/\\([\\"])/g, "$1")
        .replace(/\\t/g, "\t")
        .replace(/\\n/g, "\n")
    : raw

const chunkPath = (chunk: string): string | null => {
  const lines = chunk.split("\n")
  let fromA: string | null = null
  for (let index = 1; index < lines.length && index < 10; index++) {
    const line = lines[index]!
    if (line.startsWith("+++ ")) {
      const target = unquoteGitPath(line.slice(4))
      if (target !== "/dev/null") return target.startsWith("b/") ? target.slice(2) : target
    } else if (line.startsWith("rename to ")) {
      return unquoteGitPath(line.slice("rename to ".length))
    } else if (line.startsWith("--- ")) {
      const source = unquoteGitPath(line.slice(4))
      if (source !== "/dev/null") fromA = source.startsWith("a/") ? source.slice(2) : source
    } else if (line.startsWith("@@ ")) {
      break
    }
  }
  if (fromA !== null) return fromA
  const header = lines[0] ?? ""
  const prefix = "diff --git a/"
  if (header.startsWith(prefix)) {
    const rest = header.slice(prefix.length)
    const mid = (rest.length - 3) / 2
    if (Number.isInteger(mid) && rest.slice(mid, mid + 3) === " b/" && rest.slice(0, mid) === rest.slice(mid + 3)) {
      return rest.slice(0, mid)
    }
  }
  const marker = header.lastIndexOf(" b/")
  return marker === -1 ? null : unquoteGitPath(header.slice(marker + 3))
}

const fileDiff = (patch: string): FileDiff => ({ patch, binary: isBinaryPatch(patch), ...lineCounts(patch) })

const splitPatch = (patch: string, paths: ReadonlyArray<string>) => {
  const chunksByPath = new Map<string, string>()
  for (const chunk of patch.split(/^(?=diff --git )/m)) {
    const path = chunkPath(chunk)
    if (path !== null) chunksByPath.set(path, chunk)
  }
  const byPath = new Map<string, FileDiff>()
  for (const path of paths) {
    const chunk = chunksByPath.get(path)
    if (chunk !== undefined) byPath.set(path, fileDiff(chunk))
  }
  return byPath
}

export function ThreadDiff({ thread, fitsSplit }: { thread: Thread; fitsSplit: boolean }) {
  const worktree = useWorktrees((state) => (thread.worktreeId ? state.byId[thread.worktreeId] : undefined))
  const hasWorktree = worktree !== undefined && worktree.status !== "removed"
  const scope = useUi((state) => state.changesScopes[thread.id]) ?? (hasWorktree ? "worktree" : "turn")
  const setScope = useUi((state) => state.setChangesScope)
  const shownScope = useDeferredValue(scope)

  return (
    <div className="flex flex-col gap-3 p-4">
      <Tabs value={scope} changeAction={(value: ChangesScope) => setScope(thread.id, value)}>
        <TabsList aria-label={m.diff_scope_label()} className="w-full">
          <TabsTrigger value="worktree">{m.diff_scope_worktree()}</TabsTrigger>
          <TabsTrigger value="turn">{m.diff_scope_turn()}</TabsTrigger>
        </TabsList>
      </Tabs>
      <ChangesList
        thread={thread}
        scope={shownScope}
        stale={shownScope !== scope}
        fitsSplit={fitsSplit}
        baseLabel={
          shownScope === "worktree" && worktree
            ? m.diff_base_worktree({ baseRef: worktree.baseRef })
            : m.diff_base_turn()
        }
      />
    </div>
  )
}

interface ChangesListProps {
  readonly thread: Thread
  readonly scope: ChangesScope
  readonly stale: boolean
  readonly fitsSplit: boolean
  readonly baseLabel: string
}

function ChangesList({ thread, scope, stale, fitsSplit, baseLabel }: ChangesListProps) {
  const { changes, refresh } = useThreadChanges(thread, scope)

  return (
    <section
      aria-label={baseLabel}
      className={cn("flex flex-col gap-2 transition-opacity", stale && "opacity-60 delay-150")}
    >
      <div className="flex min-h-6 items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{baseLabel}</p>
        <Button variant="ghost" size="icon-xs" aria-label={m.diff_refresh()} title={m.diff_refresh()} onClick={refresh}>
          <RefreshIcon
            aria-hidden
            className={changes.waiting ? "animate-spin-late motion-reduce:animate-none" : undefined}
          />
        </Button>
      </div>
      <Suspense fallback={<p className="animate-reveal text-xs text-muted-foreground">{m.diff_loading()}</p>}>
        <ChangedFiles key={scope} thread={thread} scope={scope} fitsSplit={fitsSplit} />
      </Suspense>
    </section>
  )
}

const withHeldFiles = (files: ReadonlyArray<ChangedFile>, forms: ReadonlyArray<CommentForm>) => {
  const shown = [...files]
  for (const { held } of forms) {
    if (files.some((file) => file.path === held.file.path)) continue
    const next = shown.findIndex((file) => file.path > held.file.path)
    shown.splice(next === -1 ? shown.length : next, 0, held.file)
  }
  return shown
}

interface ChangedFilesProps {
  readonly thread: Thread
  readonly scope: ChangesScope
  readonly fitsSplit: boolean
}

function ChangedFiles({ thread, scope, fitsSplit }: ChangedFilesProps) {
  const changes = useAtomSuspense(threadChangesAtom(`${thread.id}\n${scope}`), { includeFailure: true })
  const root = useThreadRoot(thread)
  const decided = useChanges(selectOpenPaths(thread.id, scope))
  const setOpen = useChanges((state) => state.setOpen)
  const diffStyle = useChanges((state) => state.diffStyle)
  const setDiffStyle = useChanges((state) => state.setDiffStyle)
  const comments = useDrafts((state) => (state.byThreadId[thread.id] ?? emptyDraft).comments)
  const commentForms = useChanges(selectCommentForms(thread.id, scope))
  const revealPath = useChanges(({ revealRequest }) =>
    scope === "worktree" && revealRequest?.threadId === thread.id ? revealRequest.path : null,
  )

  const loaded = AsyncResult.isSuccess(changes) ? changes.value : null
  const paths = loaded?.files.map((file) => file.path) ?? []
  const diffs = splitPatch(loaded?.patch ?? "", paths)
  let added = 0
  let removed = 0
  for (const diff of diffs.values()) {
    added += diff.added
    removed += diff.removed
  }
  const autoOpen = opensByDefault(paths.length, added + removed)

  useEffect(() => {
    if (autoOpen) useChanges.getState().openUndecided(thread.id, scope, loaded?.files.map((file) => file.path) ?? [])
  }, [autoOpen, thread.id, scope, loaded])

  const revealMissing = revealPath !== null && !changes.waiting && !paths.includes(revealPath)
  useEffect(() => {
    if (revealMissing) useChanges.getState().clearRevealRequest()
  }, [revealMissing])

  const forms = Object.values(commentForms).filter(
    ({ target }) => target.kind === "new" || comments.some((comment) => comment.id === target.commentId),
  )
  const files = withHeldFiles(loaded?.files ?? [], forms)
  const failure = AsyncResult.isFailure(changes) && (
    <ErrorNotice cause={Cause.squash(changes.cause)} describe={(message) => m.diff_failed({ message })} />
  )
  if (files.length === 0) {
    if (failure) return failure
    return (
      <p className="text-xs text-muted-foreground">
        {loaded !== null ? m.diff_empty() : scope === "worktree" ? m.diff_no_worktree() : m.diff_no_turn()}
      </p>
    )
  }

  const isOpen = (path: string) => decided[path] ?? autoOpen
  const shownPaths = files.map((file) => file.path)
  const allOpen = shownPaths.every(isOpen)
  const allLabel = allOpen ? m.diff_collapse_all() : m.diff_expand_all()

  return (
    <DiffStyleContext value={fitsSplit ? diffStyle : "unified"}>
      {failure}
      <div className="flex min-h-7 items-center gap-2 text-xs text-muted-foreground">
        <p className="min-w-0 flex-1">
          {m.diff_summary({ count: files.length })} <LineCounts added={added} removed={removed} />
        </p>
        {fitsSplit && <DiffStyleTabs value={diffStyle} onChange={setDiffStyle} />}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={allLabel}
          title={allLabel}
          onClick={() => setOpen(thread.id, scope, shownPaths, !allOpen)}
        >
          {allOpen ? <CollapseIcon aria-hidden /> : <ExpandIcon aria-hidden />}
        </Button>
      </div>
      <ul className="flex flex-col gap-0.5">
        {files.map((file) => (
          <ChangedFileRow
            key={file.path}
            threadId={thread.id}
            scope={scope}
            file={file}
            diff={diffs.get(file.path)}
            comments={comments.filter((comment) => comment.path === file.path)}
            form={forms.find(({ held }) => held.file.path === file.path)}
            open={isOpen(file.path)}
            revealed={revealPath === file.path}
            onToggle={() => setOpen(thread.id, scope, [file.path], !isOpen(file.path))}
            onOpenFile={
              file.status === "deleted" || root === undefined
                ? undefined
                : () => openFileTab(thread.id, { root: root.path, path: file.path, mode: "preview" })
            }
          />
        ))}
      </ul>
    </DiffStyleContext>
  )
}

const USER_INPUTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const

type RowAnnotation =
  | { readonly kind: "comment"; readonly comment: LineComment }
  | ({ readonly kind: "new" } & LineSelection)

interface ChangedFileRowProps {
  readonly threadId: string
  readonly scope: ChangesScope
  readonly file: ChangedFile
  readonly diff: FileDiff | undefined
  readonly comments: ReadonlyArray<LineComment>
  readonly form: CommentForm | undefined
  readonly open: boolean
  readonly revealed: boolean
  readonly onToggle: () => void
  readonly onOpenFile: (() => void) | undefined
}

function ChangedFileRow({
  threadId,
  scope,
  file: latestFile,
  diff: latestDiff,
  comments,
  form,
  open,
  revealed,
  onToggle,
  onOpenFile,
}: ChangedFileRowProps) {
  const { path } = latestFile
  const file = form?.held.file ?? latestFile
  const diff = form ? fileDiff(form.held.patch) : latestDiff
  const changedMeanwhile = form !== undefined && form.held.patch !== latestDiff?.patch
  const toggleRef = useRef<HTMLButtonElement>(null)
  const [restoredForm] = useState(form)
  const focusRequest = form === undefined || form === restoredForm ? null : form
  const virtualizer = useVirtualizer()

  useEffect(() => {
    const toggle = toggleRef.current
    const row = toggle?.closest("li")
    if (!revealed || !row?.parentElement) return
    toggle?.focus({ preventScroll: true })
    const keepInPlace = new ResizeObserver(() => row.scrollIntoView({ block: "start" }))
    keepInPlace.observe(row.parentElement)
    const { clearRevealRequest } = useChanges.getState()
    for (const input of USER_INPUTS) window.addEventListener(input, clearRevealRequest, { capture: true })
    return () => {
      keepInPlace.disconnect()
      for (const input of USER_INPUTS) window.removeEventListener(input, clearRevealRequest, { capture: true })
    }
  }, [revealed])

  const editedComment = ({ target }: CommentForm) =>
    target.kind === "edit" ? comments.find((comment) => comment.id === target.commentId) : undefined

  const isUnsaved = (openForm: CommentForm) => {
    const typed = useChanges.getState().typedComments[openForm.id]?.trim() ?? ""
    return typed !== "" && typed !== editedComment(openForm)?.body
  }

  const scrollNear = (openForm: CommentForm) => {
    const row = toggleRef.current?.closest("li")
    const code = row?.querySelector<HTMLElement>("diffs-container")
    const lines = openForm.target.kind === "new" ? openForm.target : editedComment(openForm)
    if (!virtualizer || !code || !lines || row?.querySelector("textarea")?.checkVisibility()) return
    const share = rowShare(openForm.held.patch, lines.side ?? "RIGHT", lines.endLine)
    virtualizer.scrollTo({ top: virtualizer.getOffsetInScrollContainer(code) + share * code.clientHeight })
  }

  const openForm = (target: CommentForm["target"]) => {
    if (diff === undefined) return
    const moved = form?.target.kind === "new" && target.kind === "new"
    if (form && !moved && isUnsaved(form)) {
      scrollNear(form)
      useChanges.getState().openCommentForm(threadId, scope, { ...form })
      return
    }
    if (form && !moved) useChanges.getState().closeCommentForm(threadId, scope, path)
    useChanges.getState().openCommentForm(threadId, scope, {
      id: moved ? form.id : crypto.randomUUID(),
      target,
      held: { file, patch: diff.patch },
    })
  }

  const closeForm = () => {
    toggleRef.current?.focus({ preventScroll: true })
    useChanges.getState().closeCommentForm(threadId, scope, path)
  }

  const addComment = (selection: LineSelection, body: string) => {
    if (diff === undefined) return
    useDrafts
      .getState()
      .addComment(threadId, { id: crypto.randomUUID(), path, ...commentLines(diff.patch, selection), body })
    closeForm()
  }

  const renderComment = (comment: LineComment) =>
    form?.target.kind === "edit" && form.target.commentId === comment.id ? (
      <DiffCommentForm
        formId={form.id}
        place={comment}
        initialBody={comment.body}
        submitLabel={m.comment_update()}
        focusRequest={focusRequest}
        onSubmit={(body) => {
          useDrafts.getState().updateComment(threadId, comment.id, body)
          closeForm()
        }}
        onCancel={closeForm}
      />
    ) : (
      <LineCommentCard
        comment={comment}
        onEdit={() => openForm({ kind: "edit", commentId: comment.id, savedBody: comment.body })}
        onDelete={() => {
          toggleRef.current?.focus({ preventScroll: true })
          useDrafts.getState().removeComment(threadId, comment.id)
        }}
      />
    )

  const isInline = (comment: LineComment) => diff !== undefined && isOnPatch(diff.patch, comment)
  const outside = comments.filter((comment) => !isInline(comment))
  const annotations: Array<DiffLineAnnotation<RowAnnotation>> = comments.filter(isInline).map((comment) => ({
    side: annotationSide(comment.side ?? "RIGHT"),
    lineNumber: comment.endLine,
    metadata: { kind: "comment", comment },
  }))
  const selection = form?.target.kind === "new" ? form.target : null
  if (selection) {
    annotations.push({ side: annotationSide(selection.side), lineNumber: selection.endLine, metadata: selection })
  }

  return (
    <FileDiffRow<RowAnnotation>
      path={path}
      mark={fileStatusMark[file.status]}
      added={diff?.added ?? 0}
      removed={diff?.removed ?? 0}
      patch={diff?.patch}
      binary={diff?.binary}
      open={open}
      onToggle={onToggle}
      toggleRef={toggleRef}
      notes={
        open && (
          <>
            {changedMeanwhile && <output className="px-1.5 text-xs text-attention">{m.comment_file_changed()}</output>}
            {outside.map((comment) => (
              <div key={comment.id}>
                <p className="px-1.5 text-xs wrap-anywhere text-muted-foreground">
                  {m.comment_outside_diff({ location: commentLocation(comment) })}
                </p>
                {renderComment(comment)}
              </div>
            ))}
          </>
        )
      }
      lineAnnotations={annotations}
      selectedLines={
        selection && { start: selection.startLine, end: selection.endLine, side: annotationSide(selection.side) }
      }
      onCommentLines={(range) => {
        if (diff) openForm({ kind: "new", ...preferCurrentSide(diff.patch, lineSelection(range)) })
      }}
      renderAnnotation={({ metadata }) =>
        metadata.kind === "comment"
          ? renderComment(metadata.comment)
          : form && (
              <DiffCommentForm
                key={`${metadata.side}:${metadata.endLine}`}
                formId={form.id}
                place={{ path, ...commentLines(form.held.patch, metadata) }}
                submitLabel={m.comment_add()}
                focusRequest={focusRequest}
                onSubmit={(body) => addComment(metadata, body)}
                onCancel={closeForm}
              />
            )
      }
      actions={
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.diff_open_file({ path })}
          title={m.diff_open_file({ path })}
          disabled={onOpenFile === undefined}
          onClick={onOpenFile}
          className={cn(
            "group-hover/row:opacity-100 focus-visible:opacity-100 disabled:invisible",
            !open && "opacity-0",
          )}
        >
          <FileTextIcon aria-hidden />
        </Button>
      }
    />
  )
}

function DiffCommentForm({
  formId,
  initialBody = "",
  ...props
}: ComponentProps<typeof LineCommentForm> & { readonly formId: string }) {
  const [typed] = useState(() => useChanges.getState().typedComments[formId] ?? initialBody)
  return (
    <LineCommentForm
      {...props}
      initialBody={typed}
      onBodyChange={(body) => useChanges.getState().typeComment(formId, body)}
    />
  )
}
