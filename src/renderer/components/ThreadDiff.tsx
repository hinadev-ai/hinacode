import { useAtomSuspense } from "@effect/atom-react"
import { cn } from "cn"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Suspense, useDeferredValue, useEffect, useRef } from "react"
import type { Changes, ChangesScope, Thread } from "../../shared/domain.ts"
import { useThreadChanges } from "../lib/threadChanges.ts"
import { isBinaryPatch, lineCounts } from "../lib/patch.ts"
import { threadChangesAtom } from "../lib/rpc.ts"
import { useThreadRoot } from "../lib/threadRoot.ts"
import { m } from "../paraglide/messages.js"
import { opensByDefault, selectOpenPaths, useChanges } from "../stores/changes.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import { ErrorNotice } from "./ErrorNotice.tsx"
import { openFileTab } from "./sidePanel/surfaces.ts"
import { DiffStyleContext, DiffStyleTabs, FileDiffRow, fileStatusMark } from "./FilePatch.tsx"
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

const splitPatch = (patch: string, paths: ReadonlyArray<string>) => {
  const chunksByPath = new Map<string, string>()
  for (const chunk of patch.split(/^(?=diff --git )/m)) {
    const path = chunkPath(chunk)
    if (path !== null) chunksByPath.set(path, chunk)
  }
  const byPath = new Map<string, FileDiff>()
  for (const path of paths) {
    const chunk = chunksByPath.get(path)
    if (chunk !== undefined) byPath.set(path, { patch: chunk, binary: isBinaryPatch(chunk), ...lineCounts(chunk) })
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

  if (AsyncResult.isFailure(changes)) {
    return <ErrorNotice cause={Cause.squash(changes.cause)} describe={(message) => m.diff_failed({ message })} />
  }
  const result = changes.value
  if (result === null) {
    return (
      <p className="text-xs text-muted-foreground">{scope === "worktree" ? m.diff_no_worktree() : m.diff_no_turn()}</p>
    )
  }
  if (result.files.length === 0) return <p className="text-xs text-muted-foreground">{m.diff_empty()}</p>

  const isOpen = (path: string) => decided[path] ?? autoOpen
  const allOpen = paths.every(isOpen)
  const allLabel = allOpen ? m.diff_collapse_all() : m.diff_expand_all()

  return (
    <DiffStyleContext value={fitsSplit ? diffStyle : "unified"}>
      <div className="flex min-h-7 items-center gap-2 text-xs text-muted-foreground">
        <p className="min-w-0 flex-1">
          {m.diff_summary({ count: result.files.length })} <LineCounts added={added} removed={removed} />
        </p>
        {fitsSplit && <DiffStyleTabs value={diffStyle} onChange={setDiffStyle} />}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={allLabel}
          title={allLabel}
          onClick={() => setOpen(thread.id, scope, paths, !allOpen)}
        >
          {allOpen ? <CollapseIcon aria-hidden /> : <ExpandIcon aria-hidden />}
        </Button>
      </div>
      <ul className="flex flex-col gap-0.5">
        {result.files.map((file) => (
          <ChangedFileRow
            key={file.path}
            file={file}
            diff={diffs.get(file.path)}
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

interface ChangedFileRowProps {
  readonly file: Changes["files"][number]
  readonly diff: FileDiff | undefined
  readonly open: boolean
  readonly revealed: boolean
  readonly onToggle: () => void
  readonly onOpenFile: (() => void) | undefined
}

function ChangedFileRow({ file, diff, open, revealed, onToggle, onOpenFile }: ChangedFileRowProps) {
  const { path } = file
  const toggleRef = useRef<HTMLButtonElement>(null)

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

  return (
    <FileDiffRow
      path={path}
      mark={fileStatusMark[file.status]}
      added={diff?.added ?? 0}
      removed={diff?.removed ?? 0}
      patch={diff?.patch}
      binary={diff?.binary}
      open={open}
      onToggle={onToggle}
      toggleRef={toggleRef}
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
