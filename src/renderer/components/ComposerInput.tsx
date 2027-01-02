// oxlint-disable jsx-a11y/prefer-tag-over-role, jsx-a11y/click-events-have-key-events -- the WAI-ARIA combobox pattern: an editor driving a listbox through aria-activedescendant, which <datalist> cannot do. Keys reach the options through the editor.
import { defaultKeymap, history, historyKeymap, insertNewline } from "@codemirror/commands"
import { Compartment, EditorState, Prec } from "@codemirror/state"
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view"
import { type Ref, useEffect, useEffectEvent, useId, useImperativeHandle, useRef, useState } from "react"
import type { AgentCommand } from "../../shared/agent.ts"
import type { Artifact } from "../../shared/artifact.ts"
import type { Thread } from "../../shared/domain.ts"
import type { MentionableThreads } from "../../shared/mentions.ts"
import { fitTranscript } from "../../shared/dictation.ts"
import {
  completionAt,
  type CompletionQuery,
  continueList,
  continueQuote,
  endsWithClosedFence,
  indentList,
  listBackspace,
  quoteBackspace,
  type MentionableTerminal,
  type Suggestion,
  suggestionsFor,
} from "../../shared/composerSyntax.ts"
import { useTheme } from "../lib/appearance.ts"
import { inlineFormatsOfClipboard } from "../lib/clipboardMarkdown.ts"
import { atomicBefore, composerSyntax, type MentionChip, setComposerConfig } from "../lib/composerEditor.ts"
import { useClientSettings } from "../lib/settings.ts"
import { usePullRequestSearch } from "../lib/usePullRequestSearch.ts"
import { scrollIntoViewNearest } from "../lib/scrollIntoViewNearest.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { ProviderIcon } from "./ProviderIcon.tsx"
import { ArtifactKindIcon, artifactKindIconShape } from "./sidePanel/ArtifactKindIcon.tsx"
import { chatIconShape, FileIcon, SkillIcon, SlashIcon, TerminalIcon, terminalIconShape } from "@hinacode/icons"
import { StatusIcon } from "./ThreadPullRequests.tsx"

const mentionChips = (
  threads: MentionableThreads<Thread>,
  terminals: ReadonlyArray<MentionableTerminal>,
  artifacts: ReadonlyArray<Artifact>,
): ReadonlyArray<MentionChip> => [
  ...[...threads.sameMachine, ...threads.otherMachines].map((thread): MentionChip => ({
    kind: "thread",
    id: thread.id,
    label: thread.title,
    icon: chatIconShape,
  })),
  ...terminals.map(({ session, label }): MentionChip => ({
    kind: "terminal",
    id: session.id,
    label,
    icon: terminalIconShape,
  })),
  ...artifacts.map((artifact): MentionChip => ({
    kind: "artifact",
    id: artifact.id,
    label: artifact.title,
    icon: artifactKindIconShape(artifact),
  })),
]

const changedRange = (before: string, after: string) => {
  let from = 0
  while (from < before.length && from < after.length && before[from] === after[from]) from++
  let same = 0
  while (same < before.length - from && same < after.length - from && before.at(-1 - same) === after.at(-1 - same))
    same++
  return { from, to: before.length - same, insert: after.slice(from, after.length - same) }
}

export interface ComposerInputHandle {
  focus(): void
  holdPlace(): (text: string) => boolean
  insertToken(token: string): void
  insertAfterSelection(token: string): void
}

interface ComposerInputProps {
  readonly ref?: Ref<ComposerInputHandle>
  readonly threadId?: string
  readonly value: string
  readonly valueVersion?: number
  readonly onValueChange: (value: string) => void
  readonly commands: ReadonlyArray<AgentCommand>
  readonly files: ReadonlyArray<string>
  readonly onMentionStart: () => void
  readonly threads: MentionableThreads<Thread>
  readonly terminals: ReadonlyArray<MentionableTerminal>
  readonly artifacts: ReadonlyArray<Artifact>
  readonly projectId: string
  readonly placeholder: string
  readonly "aria-label": string
  readonly onEnter?: (event: KeyboardEvent) => void
  readonly onPaste?: (event: ClipboardEvent) => void
  readonly focusOnMount?: boolean
}

export function ComposerInput({
  ref,
  threadId,
  value,
  valueVersion,
  onValueChange,
  commands,
  files,
  onMentionStart,
  threads,
  terminals,
  artifacts,
  projectId,
  placeholder,
  "aria-label": label,
  onEnter,
  onPaste,
  focusOnMount,
}: ComposerInputProps) {
  const listId = useId()
  const parentRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const lastDocTextRef = useRef(value)
  const lastPropValueRef = useRef(value)
  const lastVersionRef = useRef(valueVersion)
  const lastThreadIdRef = useRef(threadId)
  const heldPlaceRef = useRef<{ from: number; to: number } | null>(null)
  const [attributes] = useState(() => new Compartment())
  const [historyCompartment] = useState(() => new Compartment())
  const [caretState, setCaretState] = useState<{
    readonly threadId: string | undefined
    readonly caret: number | null
    readonly completion: CompletionQuery | null
  }>({ threadId, caret: null, completion: null })
  const [selected, setSelected] = useState({ start: -1, index: 0 })
  const [dismissedState, setDismissedState] = useState<{
    readonly threadId: string | undefined
    readonly at: number | null
  }>({ threadId, at: null })
  const caret = caretState.threadId === threadId ? caretState.caret : null
  const dismissedAt = dismissedState.threadId === threadId ? dismissedState.at : null
  const setCaret = (next: number | null, nextCompletion: CompletionQuery | null) =>
    setCaretState({ threadId, caret: next, completion: nextCompletion })
  const setDismissedAt = (at: number | null) => setDismissedState({ threadId, at })
  const { codeTheme, scheme } = useTheme(useClientSettings().appearance.theme)

  const completion = caret === null ? null : (caretState.completion ?? completionAt(value, caret))
  const active = completion && completion.start !== dismissedAt ? completion : null
  const pullRequests = usePullRequestSearch(projectId, active?.trigger === "#" ? active.query : null)
  const suggestions = active ? suggestionsFor(active, commands, files, threads, terminals, artifacts, pullRequests) : []
  const open = completion !== null && suggestions.length > 0
  const activeIndex = completion?.start === selected.start ? Math.min(selected.index, suggestions.length - 1) : 0
  const optionId = (index: number) => `${listId}-${index}`

  const pick = (suggestion: Suggestion) => {
    const view = viewRef.current
    if (view === null || completion === null) return
    const insert = `${suggestion.insert} `
    const to = completion.end + (view.state.sliceDoc(completion.end, completion.end + 1) === " " ? 1 : 0)
    view.dispatch({
      changes: { from: completion.start, to, insert },
      selection: { anchor: completion.start + insert.length },
    })
    view.focus()
  }

  const move = (step: 1 | -1) =>
    setSelected({
      start: completion?.start ?? -1,
      index: (activeIndex + step + suggestions.length) % suggestions.length,
    })

  const keyDown = useEffectEvent((event: KeyboardEvent, view: EditorView) => {
    if (event.isComposing) return false
    const suggestion = suggestions[activeIndex]
    if (open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      move(event.key === "ArrowDown" ? 1 : -1)
      return true
    }
    if (open && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey && suggestion) {
      pick(suggestion)
      return true
    }
    if (open && event.key === "Escape") {
      event.stopPropagation()
      setDismissedAt(completion.start)
      return true
    }
    if (event.key !== "Backspace" && event.key !== "Enter" && event.key !== "Tab" && event.key !== "ArrowDown") {
      return false
    }
    const { main } = view.state.selection
    const needsListEdit =
      (event.key === "Backspace" && main.empty) ||
      (event.key === "Enter" && event.shiftKey) ||
      (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey)
    if (needsListEdit) {
      const text = view.state.doc.toString()
      const listEdit =
        event.key === "Backspace"
          ? (listBackspace(text, main.head) ?? quoteBackspace(text, main.head))
          : event.key === "Enter"
            ? (continueList(text, main.from, main.to) ?? continueQuote(text, main.from, main.to))
            : indentList(text, main.head, event.shiftKey ? -1 : 1)
      if (listEdit !== null) {
        view.dispatch({ changes: listEdit, selection: { anchor: listEdit.anchor }, scrollIntoView: true })
        return true
      }
    }
    if (event.key === "Backspace" && main.empty) {
      const chip = atomicBefore(view, main.head)
      if (chip !== null) {
        const spaceAfter = view.state.sliceDoc(chip.to, chip.to + 1) === " " ? 1 : 0
        view.dispatch({ changes: { from: chip.from, to: chip.to + spaceAfter } })
        return true
      }
      return false
    }
    if (event.key === "ArrowDown") {
      const plainKey = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey
      const onLastLine = main.empty && view.state.doc.lineAt(main.head).number === view.state.doc.lines
      if (plainKey && onLastLine && endsWithClosedFence(view.state.doc.toString())) {
        const end = view.state.doc.length
        view.dispatch({ changes: { from: end, insert: "\n" }, selection: { anchor: end + 1 }, scrollIntoView: true })
        return true
      }
      return false
    }
    if (event.key !== "Enter") return false
    if (event.shiftKey || onEnter === undefined) insertNewline(view)
    else if (!event.repeat) onEnter(event)
    return true
  })

  const changed = useEffectEvent((update: ViewUpdate) => {
    if (!update.docChanged && !update.selectionSet) return
    const text = update.state.doc.toString()
    if (update.docChanged) {
      const held = heldPlaceRef.current
      if (held !== null) held.from = held.to = update.changes.mapPos(held.to, 1)
      const previous = lastDocTextRef.current
      lastDocTextRef.current = text
      if (text !== previous) onValueChange(text)
    }
    const { head } = update.state.selection.main
    const next = completionAt(text, head)
    if (next !== null) setCaret(head, next)
    else if (caret !== null) setCaret(null, null)
    if (dismissedAt !== null && (next?.start ?? null) !== dismissedAt) setDismissedAt(null)
    if (next?.trigger === "@" && next.start !== completion?.start) onMentionStart()
  })
  const pasted = useEffectEvent((event: ClipboardEvent) => onPaste?.(event))
  const initialText = useEffectEvent(() => value)
  const shouldFocusOnMount = useEffectEvent(() => focusOnMount === true)

  useEffect(() => {
    const view = new EditorView({
      parent: parentRef.current!,
      state: EditorState.create({
        doc: initialText(),
        extensions: [
          historyCompartment.of(history()),
          composerSyntax,
          attributes.of([]),
          Prec.highest(
            EditorView.domEventHandlers({
              keydown: (event, editor) => {
                const handled = keyDown(event, editor)
                if (handled) event.preventDefault()
                return handled
              },
              keypress: (event) => {
                if (event.key !== "Enter") return false
                event.preventDefault()
                return true
              },
              paste: (event, editor) => {
                pasted(event)
                if (event.defaultPrevented) return true
                const formatted = event.clipboardData === null ? null : inlineFormatsOfClipboard(event.clipboardData)
                if (formatted === null) return false
                event.preventDefault()
                editor.dispatch({
                  ...editor.state.replaceSelection(formatted),
                  scrollIntoView: true,
                  userEvent: "input.paste",
                })
                return true
              },
            }),
          ),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.updateListener.of(changed),
        ],
      }),
    })
    viewRef.current = view
    // FIXME: CodeMirror always sets aria-multiline, which a combobox may not carry, and its attribute facet cannot unset it. It only rewrites changed values, so removing it once sticks.
    view.contentDOM.removeAttribute("aria-multiline")
    if (shouldFocusOnMount()) view.focus()
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [attributes, historyCompartment])
  useImperativeHandle(ref, () => {
    const insertAt = (view: EditorView, token: string, from: number, to: number) => {
      const before = from === 0 ? "" : view.state.sliceDoc(from - 1, from)
      const insert = `${before === "" || /\s/.test(before) ? "" : " "}${token} `
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        scrollIntoView: true,
        userEvent: "input",
      })
      view.focus()
    }
    return {
      focus: () => viewRef.current?.focus(),
      insertToken: (token) => {
        const view = viewRef.current
        if (view !== null) insertAt(view, token, view.state.selection.main.from, view.state.selection.main.to)
      },
      insertAfterSelection: (token) => {
        const view = viewRef.current
        if (view !== null) insertAt(view, token, view.state.selection.main.to, view.state.selection.main.to)
      },
      holdPlace: () => {
        const view = viewRef.current
        if (view === null) return () => false
        const { from, to } = view.state.selection.main
        const place = { from, to }
        heldPlaceRef.current = place
        return (text) => {
          if (viewRef.current !== view || heldPlaceRef.current !== place) return false
          const { state } = view
          const insert = fitTranscript(state.sliceDoc(0, place.from), text, state.sliceDoc(place.to))
          const caretIsThere = state.selection.main.from === place.from && state.selection.main.to === place.to
          view.dispatch({
            changes: { ...place, insert },
            ...(caretIsThere && { selection: { anchor: place.from + insert.length }, scrollIntoView: true }),
          })
          return true
        }
      },
    }
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (view === null) return
    const switched = lastThreadIdRef.current !== threadId
    lastThreadIdRef.current = threadId
    if (switched) heldPlaceRef.current = null
    const propChanged = lastPropValueRef.current !== value || lastVersionRef.current !== valueVersion
    lastPropValueRef.current = value
    lastVersionRef.current = valueVersion
    if (!switched && !propChanged) return
    const needsDocUpdate = view.state.doc.toString() !== value
    if (!switched && !needsDocUpdate) return
    const shown = lastDocTextRef.current
    const restoresBefore = !switched && shown !== "" && value.endsWith(shown)
    const restored = value.length - shown.length
    const { anchor, head } = view.state.selection.main
    lastDocTextRef.current = value
    view.dispatch({
      ...(restoresBefore
        ? {
            changes: { from: 0, insert: value.slice(0, -shown.length) },
            selection: { anchor: anchor + restored, head: head + restored },
          }
        : needsDocUpdate
          ? { changes: changedRange(view.state.doc.toString(), value), selection: { anchor: value.length } }
          : {}),
      ...(switched ? { effects: historyCompartment.reconfigure(history()) } : {}),
    })
  }, [threadId, value, valueVersion, historyCompartment])

  const activeOptionId = open ? optionId(activeIndex) : ""
  useEffect(() => {
    const view = viewRef.current
    if (view === null) return
    setComposerConfig(view, {
      commands,
      files,
      mentions: mentionChips(threads, terminals, artifacts),
      placeholder,
      codeTheme,
      scheme,
    })
  }, [commands, files, threads, terminals, artifacts, placeholder, codeTheme, scheme])
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: attributes.reconfigure(
        Prec.highest(
          EditorView.contentAttributes.of({
            role: "combobox",
            "aria-label": label,
            "aria-description": placeholder,
            "aria-autocomplete": "list",
            "aria-expanded": String(open),
            ...(open ? { "aria-controls": listId, "aria-activedescendant": activeOptionId } : {}),
          }),
        ),
      ),
    })
  }, [attributes, label, placeholder, open, listId, activeOptionId])

  return (
    <>
      <div ref={parentRef} className="flex min-h-[calc(1lh+1rem)] flex-col text-sm" />
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label={listLabel[completion.trigger]()}
          className="absolute inset-x-0 bottom-full mb-2 max-h-72 scrollbar-gutter-stable overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {suggestions.map((suggestion, index) => (
            <div
              key={suggestion.insert}
              id={optionId(index)}
              ref={index === activeIndex ? scrollIntoViewNearest : undefined}
              role="option"
              tabIndex={-1}
              aria-selected={index === activeIndex}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(suggestion)}
              onMouseMove={() => index !== activeIndex && setSelected({ start: completion.start, index })}
              className="flex cursor-default items-baseline gap-2 rounded-[9px] px-2 py-1.5 text-sm aria-selected:bg-accent aria-selected:text-accent-foreground"
            >
              <SuggestionRow suggestion={suggestion} />
            </div>
          ))}
        </div>
      )}
    </>
  )
}

const listLabel = {
  "@": m.composer_mentions_label,
  "#": m.composer_pull_requests_label,
  "/": m.composer_commands_label,
  $: m.composer_commands_label,
} satisfies Record<CompletionQuery["trigger"], () => string>

function commandKind(command: AgentCommand) {
  if (command.builtin === true) return m.composer_kind_command()
  if (command.scope === "user") return m.composer_kind_user_skill()
  if (command.scope === "project") return m.composer_kind_project_skill()
  return m.composer_kind_skill()
}

function SuggestionRow({ suggestion }: { suggestion: Suggestion }) {
  if (suggestion.type === "thread") {
    const { thread } = suggestion
    return (
      <>
        <span className="self-center">
          <ProviderIcon provider={thread.provider} />
        </span>
        <span className="min-w-0 truncate">{thread.title}</span>
        <span className="shrink-0 font-mono text-xs text-muted-foreground">{thread.model}</span>
      </>
    )
  }
  if (suggestion.type === "terminal") {
    const { session } = suggestion
    return (
      <>
        <TerminalIcon aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground" />
        <span className="shrink-0">{suggestion.label}</span>
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{session.cwd}</span>
        {session.status === "exited" && (
          <span className="ms-auto shrink-0 ps-2 text-xs text-muted-foreground">{m.terminal_tab_exited()}</span>
        )}
      </>
    )
  }
  if (suggestion.type === "artifact") {
    const { artifact } = suggestion
    return (
      <>
        <ArtifactKindIcon artifact={artifact} className="size-3.5 shrink-0 self-center text-muted-foreground" />
        <span className="min-w-0 truncate">{artifact.title}</span>
      </>
    )
  }
  if (suggestion.type === "pullRequest") {
    const { pullRequest } = suggestion
    return (
      <>
        <StatusIcon status={pullRequest.status} colored className="size-3.5 shrink-0 self-center" />
        <span className="shrink-0 font-mono text-muted-foreground">{suggestion.insert}</span>
        <span className="min-w-0 truncate">{pullRequest.title}</span>
        <span className="ms-auto shrink-0 ps-2 text-xs text-muted-foreground">{pullRequest.author}</span>
      </>
    )
  }
  if (suggestion.type === "file") {
    const slash = suggestion.path.lastIndexOf("/")
    return (
      <>
        <FileIcon aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground" />
        <span className="shrink-0 font-mono">{suggestion.path.slice(slash + 1)}</span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">{suggestion.path.slice(0, slash + 1)}</span>
      </>
    )
  }
  const { command } = suggestion
  const isSkill = command.builtin !== true
  return (
    <>
      {isSkill ? (
        <SkillIcon aria-hidden className="size-3.5 shrink-0 self-center text-syntax-token" />
      ) : (
        <SlashIcon aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground" />
      )}
      <span className={cn("shrink-0 font-mono", isSkill && "text-syntax-token")}>{suggestion.insert}</span>
      {command.argumentHint !== "" && (
        <span className="max-w-1/3 shrink-0 truncate font-mono text-xs text-muted-foreground">
          {command.argumentHint}
        </span>
      )}
      <span className="min-w-0 truncate text-xs text-muted-foreground">{command.description}</span>
      <span className="ms-auto shrink-0 ps-2 text-xs text-muted-foreground">{commandKind(command)}</span>
    </>
  )
}
