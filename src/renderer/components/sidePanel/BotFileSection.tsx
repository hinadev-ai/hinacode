import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  type KeyboardEvent,
  type ReactNode,
  startTransition,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
} from "react"
import {
  INSTRUCTIONS_FILE,
  isThreadBusy,
  MEMORY_FILE,
  MEMORY_LINE_CAP,
  memoryLineCount,
  type ThreadStatus,
} from "../../../shared/domain.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise, fileContentAtom, fileContentKey, onPushEvent, RpcError } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { Markdown } from "../Markdown.tsx"
import { Button } from "../ui/button.tsx"
import { FieldError } from "../ui/field.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { Section } from "./Section.tsx"

const MEMORY_NEAR_CAP = MEMORY_LINE_CAP - 20

export type BotFileName = typeof MEMORY_FILE | typeof INSTRUCTIONS_FILE

export const botFileTitles: Record<BotFileName, () => string> = {
  [INSTRUCTIONS_FILE]: m.bot_instructions_title,
  [MEMORY_FILE]: m.bot_memory_title,
}

const emptyTexts: Record<BotFileName, () => string> = {
  [INSTRUCTIONS_FILE]: m.bot_instructions_empty,
  [MEMORY_FILE]: m.bot_memory_empty,
}

export function BotFile({
  root,
  path,
  status,
  close,
}: {
  root: string
  path: BotFileName
  status: ThreadStatus
  close: ReactNode
}) {
  useEffect(() => {
    callPromise("fs.watch", { root, paths: [""] }).catch(() => undefined)
    return () => void callPromise("fs.watch", { root, paths: [] }).catch(() => undefined)
  }, [root])

  return (
    <BotFileSection
      root={root}
      busy={isThreadBusy(status)}
      path={path}
      title={botFileTitles[path]()}
      empty={emptyTexts[path]()}
      close={close}
    />
  )
}

const withoutTitle = (text: string) => text.replace(/^# .*(\n|$)/, "")

type Problem = { readonly kind: "conflict" } | { readonly kind: "failed"; readonly message: string }

interface BotFileLocation {
  readonly root: string
  readonly path: BotFileName
}

function useBotFile({ root, path, busy }: BotFileLocation & { readonly busy: boolean }) {
  const contentAtom = fileContentAtom(fileContentKey(root, path))
  const result = useAtomValue(contentAtom)
  const reload = useAtomRefresh(contentAtom)

  // FIXME: remote machines do not send fs.changed, so a project there only shows its edits when its turn ends
  const wasBusy = useRef(busy)
  useEffect(() => {
    if (wasBusy.current && !busy) reload()
    wasBusy.current = busy
  }, [busy, reload])

  useEffect(
    () =>
      onPushEvent((event) => {
        if (event.type === "fs.changed" && event.root === root && event.path === "") reload()
      }),
    [reload, root],
  )

  return { result, reload }
}

interface BotFileSectionProps extends BotFileLocation {
  readonly busy: boolean
  readonly title: string
  readonly empty: string
  readonly close: ReactNode
}

function BotFileSection({ root, busy, path, title, empty, close }: BotFileSectionProps) {
  const { result, reload } = useBotFile({ root, path, busy })
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef(false)
  const readFailure = AsyncResult.isFailure(result) ? Cause.squash(result.cause) : null
  const missing = readFailure instanceof RpcError && readFailure.tag === "FsAccessError"
  const disk = AsyncResult.isSuccess(result) ? result.value.content : null

  const [seenDisk, setSeenDisk] = useState(disk)
  if (disk !== seenDisk) {
    // oxlint-disable-next-line hinacode/no-render-set-state -- clears stale saved banner when disk content changes
    setSeenDisk(disk)
    // oxlint-disable-next-line hinacode/no-render-set-state -- clears stale saved banner when disk content changes
    setSaved(null)
  }

  useLayoutEffect(() => {
    if (!editing && returnFocus.current) editButtonRef.current?.focus()
    returnFocus.current = editing
  }, [editing])

  const shown = saved ?? disk
  const header = (edit: ReactNode = null) => (
    <div className="flex shrink-0 items-center gap-2">
      <span className="font-mono text-xs text-muted-foreground">{path}</span>
      {edit}
      {close}
    </div>
  )

  if (editing) {
    return (
      <Section title={title} action={header()}>
        <BotFileEditor
          root={root}
          path={path}
          initial={shown}
          onCancel={() => startTransition(() => setEditing(false))}
          onSaved={(text) => {
            startTransition(() => {
              setSaved(text)
              setEditing(false)
            })
            reload()
          }}
        />
      </Section>
    )
  }

  if (AsyncResult.isInitial(result)) {
    return (
      <Section title={title} action={header()}>
        <p className="text-sm text-muted-foreground">{m.bot_file_loading()}</p>
      </Section>
    )
  }

  if (readFailure !== null && !missing) {
    return (
      <Section title={title} action={header()}>
        <FieldError>{m.bot_file_read_failed({ file: path, message: errorMessage(readFailure) })}</FieldError>
      </Section>
    )
  }

  const editable = missing || (AsyncResult.isSuccess(result) && !result.value.truncated && !result.value.binary)

  return (
    <Section
      title={title}
      action={header(
        editable && (
          <Button
            ref={editButtonRef}
            variant="ghost"
            size="xs"
            aria-label={m.bot_file_edit_label({ file: path })}
            action={() => setEditing(true)}
          >
            {m.bot_file_edit()}
          </Button>
        ),
      )}
    >
      <BotFileText path={path} text={shown} empty={empty} />
      <MemoryLines path={path} text={shown ?? ""} />
    </Section>
  )
}

function BotFileText({ path, text, empty }: Pick<BotFileLocation, "path"> & { text: string | null; empty: string }) {
  if (text === null) return <p className="text-sm text-muted-foreground">{m.bot_file_missing({ file: path })}</p>
  const body = withoutTitle(text)
  if (body.trim() === "") return <p className="text-sm text-muted-foreground">{empty}</p>
  return <Markdown text={body} className="prose-sm prose-headings:text-sm" />
}

function MemoryLines({ path, text }: Pick<BotFileLocation, "path"> & { text: string }) {
  const lines = path === MEMORY_FILE ? memoryLineCount(text) : 0
  if (lines < MEMORY_NEAR_CAP) return null
  return (
    <p className={cn("text-xs", lines > MEMORY_LINE_CAP ? "text-attention" : "text-muted-foreground")}>
      {m.bot_memory_lines({ count: lines, cap: MEMORY_LINE_CAP })}
    </p>
  )
}

interface BotFileEditorProps extends BotFileLocation {
  readonly initial: string | null
  readonly onCancel: () => void
  readonly onSaved: (text: string) => void
}

function BotFileEditor({ root, path, initial, onCancel, onSaved }: BotFileEditorProps) {
  const [base, setBase] = useState(initial)
  const [text, setText] = useState(initial ?? "")
  const [problem, setProblem] = useState<Problem | null>(null)
  const [saving, startSaving] = useTransition()
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    textarea?.focus()
    textarea?.setSelectionRange(textarea.value.length, textarea.value.length)
  }, [])

  const save = () => {
    if (saving) return
    startSaving(async () => {
      try {
        // FIXME: fs.write refuses a missing file, so create it empty and write over ""
        if (base === null) await callPromise("fs.create", { root, path, kind: "file" }).catch(() => undefined)
        await callPromise("fs.write", { root, path, content: text, expected: base ?? "" })
        onSaved(text)
      } catch (cause) {
        setProblem(
          cause instanceof RpcError && cause.tag === "FsWriteConflict"
            ? { kind: "conflict" }
            : { kind: "failed", message: errorMessage(cause) },
        )
      }
    })
  }
  const loadLatest = () =>
    startSaving(async () => {
      try {
        const { content } = await callPromise("fs.read", { root, path })
        setBase(content)
        setText(content)
        setProblem(null)
        textareaRef.current?.focus()
      } catch (cause) {
        setProblem({ kind: "failed", message: errorMessage(cause) })
      }
    })
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      if (!saving) onCancel()
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      save()
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Textarea
        ref={textareaRef}
        aria-label={m.bot_file_text_label({ file: path })}
        aria-invalid={problem !== null || undefined}
        className="max-h-96"
        value={text}
        readOnly={saving}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {problem?.kind === "conflict" && (
        <div className="flex flex-col items-start gap-1">
          <FieldError>{m.bot_file_conflict({ file: path })}</FieldError>
          <Button variant="outline" size="xs" disabled={saving} onClick={loadLatest}>
            {m.bot_file_load_latest()}
          </Button>
        </div>
      )}
      {problem?.kind === "failed" && (
        <FieldError>{m.bot_file_save_failed({ file: path, message: problem.message })}</FieldError>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={saving} action={onCancel}>
          {m.bot_file_cancel()}
        </Button>
        <Button size="sm" disabled={saving} onClick={save}>
          {m.bot_file_save()}
        </Button>
      </div>
      <MemoryLines path={path} text={text} />
    </div>
  )
}
