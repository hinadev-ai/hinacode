import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type KeyboardEvent, useEffect, useRef, useState, useTransition } from "react"
import {
  INSTRUCTIONS_FILE,
  isThreadBusy,
  MEMORY_FILE,
  MEMORY_LINE_CAP,
  memoryLineCount,
  type ThreadStatus,
} from "../../../shared/domain.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise, fileContentAtom, onPushEvent, RpcError } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { Markdown } from "../Markdown.tsx"
import { Button } from "../ui/button.tsx"
import { FieldError } from "../ui/field.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { Section } from "./Section.tsx"

const MEMORY_NEAR_CAP = MEMORY_LINE_CAP - 20

export function BotFiles({ root, status }: { root: string; status: ThreadStatus }) {
  useEffect(() => {
    callPromise("fs.watch", { root, paths: [""] }).catch(() => undefined)
    return () => void callPromise("fs.watch", { root, paths: [] }).catch(() => undefined)
  }, [root])

  return (
    <>
      <BotFileSection
        root={root}
        busy={isThreadBusy(status)}
        path={INSTRUCTIONS_FILE}
        title={m.bot_instructions_title()}
        empty={m.bot_instructions_empty()}
      />
      <BotFileSection
        root={root}
        busy={isThreadBusy(status)}
        path={MEMORY_FILE}
        title={m.bot_memory_title()}
        empty={m.bot_memory_empty()}
      />
    </>
  )
}

const withoutTitle = (text: string) => text.replace(/^# .*(\n|$)/, "")

type Draft = { readonly base: string | null; readonly text: string }

type Problem = { readonly kind: "conflict" } | { readonly kind: "failed"; readonly message: string }

interface BotFileSectionProps {
  readonly root: string
  readonly busy: boolean
  readonly path: typeof MEMORY_FILE | typeof INSTRUCTIONS_FILE
  readonly title: string
  readonly empty: string
}

function BotFileSection({ root, busy, path, title, empty }: BotFileSectionProps) {
  const contentAtom = fileContentAtom(JSON.stringify([root, path]))
  const result = useAtomValue(contentAtom)
  const reload = useAtomRefresh(contentAtom)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [saving, startSaving] = useTransition()
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const returnFocus = useRef(false)
  const editing = draft !== null
  const readFailure = AsyncResult.isFailure(result) ? Cause.squash(result.cause) : null
  const missing = readFailure instanceof RpcError && readFailure.tag === "FsAccessError"
  const disk = AsyncResult.isSuccess(result) ? result.value.content : null

  const [seenDisk, setSeenDisk] = useState(disk)
  if (disk !== seenDisk) {
    setSeenDisk(disk)
    setSaved(null)
  }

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

  useEffect(() => {
    const textarea = textareaRef.current
    if (editing && textarea) {
      textarea.focus()
      textarea.setSelectionRange(textarea.value.length, textarea.value.length)
    } else if (returnFocus.current) editButtonRef.current?.focus()
    returnFocus.current = false
  }, [editing])

  if (AsyncResult.isInitial(result)) {
    return (
      <Section title={title}>
        <p className="text-sm text-muted-foreground">{m.bot_file_loading()}</p>
      </Section>
    )
  }

  if (AsyncResult.isFailure(result) && !missing) {
    return (
      <Section title={title}>
        <FieldError>{m.bot_file_read_failed({ file: path, message: errorMessage(readFailure) })}</FieldError>
      </Section>
    )
  }

  const shown = saved ?? disk
  const editable = missing || (AsyncResult.isSuccess(result) && !result.value.truncated && !result.value.binary)
  const lines = path === MEMORY_FILE ? memoryLineCount(draft?.text ?? shown ?? "") : 0

  const startEditing = () => {
    setProblem(null)
    setDraft({ base: shown, text: shown ?? "" })
  }
  const stopEditing = () => {
    returnFocus.current = true
    setProblem(null)
    setDraft(null)
  }
  const save = () => {
    if (draft === null || saving) return
    startSaving(async () => {
      try {
        // FIXME: fs.write refuses a missing file, so create it empty and write over ""
        if (draft.base === null) await callPromise("fs.create", { root, path, kind: "file" }).catch(() => undefined)
        await callPromise("fs.write", { root, path, content: draft.text, expected: draft.base ?? "" })
        setSaved(draft.text)
        stopEditing()
        reload()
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
        setDraft({ base: content, text: content })
        setProblem(null)
        textareaRef.current?.focus()
        reload()
      } catch (cause) {
        setProblem({ kind: "failed", message: errorMessage(cause) })
      }
    })
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      if (!saving) stopEditing()
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      save()
    }
  }

  const action = (
    <div className="flex items-center gap-2">
      <span className="font-mono text-xs text-muted-foreground">{path}</span>
      {!editing && editable && (
        <Button
          ref={editButtonRef}
          variant="ghost"
          size="xs"
          aria-label={m.bot_file_edit_label({ file: path })}
          action={startEditing}
        >
          {m.bot_file_edit()}
        </Button>
      )}
    </div>
  )

  return (
    <Section title={title} action={action}>
      {editing ? (
        <div className="flex flex-col gap-2">
          <Textarea
            ref={textareaRef}
            aria-label={m.bot_file_text_label({ file: path })}
            aria-invalid={problem !== null || undefined}
            className="max-h-96"
            value={draft.text}
            readOnly={saving}
            onChange={(event) => setDraft({ ...draft, text: event.target.value })}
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
            <Button variant="ghost" size="sm" disabled={saving} action={stopEditing}>
              {m.bot_file_cancel()}
            </Button>
            <Button size="sm" disabled={saving} onClick={save}>
              {m.bot_file_save()}
            </Button>
          </div>
        </div>
      ) : shown === null ? (
        <p className="text-sm text-muted-foreground">{m.bot_file_missing({ file: path })}</p>
      ) : withoutTitle(shown ?? "").trim() === "" ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <Markdown text={withoutTitle(shown ?? "")} className="prose-sm prose-headings:text-sm" />
      )}
      {lines >= MEMORY_NEAR_CAP && (
        <p className={cn("text-xs", lines > MEMORY_LINE_CAP ? "text-attention" : "text-muted-foreground")}>
          {m.bot_memory_lines({ count: lines, cap: MEMORY_LINE_CAP })}
        </p>
      )}
    </Section>
  )
}
