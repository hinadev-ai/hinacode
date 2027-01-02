import { EditorState, type Extension, type Range, StateEffect, StateField } from "@codemirror/state"
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view"
import type { ReactNode } from "react"
import type { AgentCommand } from "../../shared/agent.ts"
import { type KnownTokens, quoteContentStart } from "../../shared/composerSyntax.ts"
import { type Mention, type MentionKind, mentionToken, parseMention } from "../../shared/mentions.ts"
import { chipClass, chipIconClass, chipIconShape } from "../components/CommandChip.tsx"
import { codeRuns, highlighterFor, type Loaded } from "./codeTokens.ts"
import { composerMarks } from "./composerMarks.ts"
import { iconDom } from "./iconDom.ts"
import { keyIconShape } from "@hinacode/icons"

export interface MentionChip extends Mention {
  readonly label: string
  readonly icon: ReactNode
}

interface ComposerConfig {
  readonly commands: ReadonlyArray<AgentCommand>
  readonly files: ReadonlyArray<string>
  readonly mentions: ReadonlyArray<MentionChip>
  readonly placeholder: string
  readonly codeTheme: string | undefined
  readonly scheme: "dark" | "light"
}

interface Config extends ComposerConfig {
  readonly known: KnownTokens
  readonly mentionsByToken: ReadonlyMap<string, MentionChip>
}

const mentionIds = (mentions: ReadonlyArray<MentionChip>, kind: MentionKind) =>
  new Set(mentions.filter((mention) => mention.kind === kind).map((mention) => mention.id))

const withKnown = (config: ComposerConfig): Config => ({
  ...config,
  known: {
    commands: new Set(config.commands.map((command) => command.trigger + command.name)),
    files: new Set(config.files),
    threads: mentionIds(config.mentions, "thread"),
    terminals: mentionIds(config.mentions, "terminal"),
    artifacts: mentionIds(config.mentions, "artifact"),
  },
  mentionsByToken: new Map(config.mentions.map((mention) => [mentionToken(mention), mention])),
})

const sameMentions = (a: ReadonlyArray<MentionChip>, b: ReadonlyArray<MentionChip>) =>
  a === b ||
  (a.length === b.length &&
    a.every(
      (item, index) =>
        item.kind === b[index]?.kind &&
        item.id === b[index]?.id &&
        item.label === b[index]?.label &&
        item.icon === b[index]?.icon,
    ))

const sameCommands = (a: ReadonlyArray<AgentCommand>, b: ReadonlyArray<AgentCommand>) =>
  a === b ||
  (a.length === b.length &&
    a.every(
      (item, index) =>
        item.trigger === b[index]?.trigger &&
        item.name === b[index]?.name &&
        item.label === b[index]?.label &&
        item.argumentHint === b[index]?.argumentHint &&
        item.builtin === b[index]?.builtin,
    ))

const sameConfig = (a: ComposerConfig, b: ComposerConfig) =>
  a.files === b.files &&
  a.placeholder === b.placeholder &&
  a.codeTheme === b.codeTheme &&
  a.scheme === b.scheme &&
  sameMentions(a.mentions, b.mentions) &&
  sameCommands(a.commands, b.commands)

const setConfig = StateEffect.define<ComposerConfig>()
const redraw = StateEffect.define<null>()

const configField = StateField.define<Config>({
  create: () =>
    withKnown({
      commands: [],
      files: [],
      mentions: [],
      placeholder: "",
      codeTheme: undefined,
      scheme: "dark",
    }),
  update: (config, transaction) =>
    transaction.effects.reduce((next, effect) => (effect.is(setConfig) ? withKnown(effect.value) : next), config),
})

export function setComposerConfig(view: EditorView, config: ComposerConfig) {
  if (!sameConfig(view.state.field(configField), config)) view.dispatch({ effects: setConfig.of(config) })
}

interface Chip {
  readonly kind: "command" | "mention"
  readonly icon: ReactNode
  readonly trigger: string
  readonly label: string
}

const commandChip = (command: AgentCommand): Chip => ({
  kind: "command",
  icon: chipIconShape(command),
  trigger: command.trigger,
  label: command.label ?? command.name,
})

const mentionAt = (config: Config, token: string): MentionChip | undefined => {
  const parsed = parseMention(token)
  return parsed?.kind === "secret"
    ? { ...parsed, label: parsed.id, icon: keyIconShape }
    : config.mentionsByToken.get(token)
}

const mentionChip = (mention: MentionChip): Chip => ({
  kind: "mention",
  icon: mention.icon,
  trigger: "@",
  label: mention.label,
})

class ChipWidget extends WidgetType {
  readonly chip: Chip

  constructor(chip: Chip) {
    super()
    this.chip = chip
  }

  override eq(other: ChipWidget) {
    return (
      other.chip.kind === this.chip.kind &&
      other.chip.icon === this.chip.icon &&
      other.chip.trigger === this.chip.trigger &&
      other.chip.label === this.chip.label
    )
  }

  toDOM() {
    const chip = document.createElement("span")
    chip.className = `${chipClass} max-w-64`
    chip.dataset["kind"] = this.chip.kind
    chip.title = this.chip.label
    const icon = iconDom(this.chip.icon, { "aria-hidden": "true", className: chipIconClass })
    const trigger = document.createElement("span")
    trigger.className = "sr-only"
    trigger.textContent = this.chip.trigger
    const label = document.createElement("span")
    label.className = "truncate"
    label.textContent = this.chip.label
    chip.append(icon, trigger, label)
    return chip
  }
}

class TextWidget extends WidgetType {
  readonly className: string
  readonly text: string

  constructor(className: string, text = "") {
    super()
    this.className = className
    this.text = text
  }

  override eq(other: TextWidget) {
    return other.className === this.className && other.text === this.text
  }

  toDOM() {
    const span = document.createElement("span")
    span.className = this.className
    span.textContent = this.text
    return span
  }
}

const dot = new TextWidget("text-muted-foreground", "•")
const rule = new TextWidget("inline-block w-full border-t border-border align-middle")

const markClass = {
  code: "rounded-sm bg-muted font-mono",
  strong: "font-semibold",
  command: "text-syntax-token",
  mention: "text-syntax-token",
  marker: "text-muted-foreground",
}

const LIST_INDENT_COLUMN_EM = 0.5
const LIST_MARKER_WIDTH = "1.25em"
const listTextStart = `calc(var(--list-indent) + ${LIST_MARKER_WIDTH})`

const placeholderBefore =
  "before:pointer-events-none before:float-left before:-mb-[1lh] before:h-lh before:w-full before:truncate before:text-muted-foreground before:content-[attr(data-placeholder)]"
const placeholderAfter = "after:pointer-events-none after:text-muted-foreground after:content-[attr(data-placeholder)]"

const MAX_UNKNOWN_LANGUAGES = 16

const highlighters = new Map<string, Loaded>()
const unknownLanguages = new Set<string>()
const waitingViews = new Map<string, Set<EditorView>>()
const destroyedViews = new WeakSet<EditorView>()

const markUnknownLanguage = (key: string) => {
  unknownLanguages.delete(key)
  unknownLanguages.add(key)
  if (unknownLanguages.size > MAX_UNKNOWN_LANGUAGES) {
    const oldest = unknownLanguages.values().next().value
    if (oldest !== undefined) unknownLanguages.delete(oldest)
  }
}

function build(view: EditorView, cachedFenceRanges: ReadonlyArray<Range<Decoration>> | null) {
  const { state } = view
  const config = state.field(configField)
  const text = state.doc.toString()
  const { main } = state.selection
  const decorations: Array<Range<Decoration>> = []
  const fenceRanges: Array<Range<Decoration>> = cachedFenceRanges === null ? [] : [...cachedFenceRanges]
  const chips: Array<Range<Decoration>> = []
  const atomic: Array<Range<Decoration>> = []
  for (const mark of composerMarks(text, config.known, config.commands, main.empty ? main.head : null)) {
    const mention = mark.kind === "mention" ? mentionAt(config, text.slice(mark.from, mark.to)) : undefined
    if (mark.kind === "chip") {
      const chip = Decoration.replace({ widget: new ChipWidget(commandChip(mark.command)) }).range(mark.from, mark.to)
      decorations.push(chip)
      chips.push(chip)
      atomic.push(chip)
    } else if (mark.kind === "mention" && mention !== undefined) {
      const chip = Decoration.replace({ widget: new ChipWidget(mentionChip(mention)) }).range(mark.from, mark.to)
      decorations.push(chip)
      atomic.push(chip)
    } else if (mark.kind === "dot") {
      const replaced = Decoration.replace({ widget: dot }).range(mark.from, mark.to)
      decorations.push(replaced)
      atomic.push(replaced)
    } else if (mark.kind === "hidden") {
      const hidden = Decoration.replace({}).range(mark.from, mark.to)
      decorations.push(hidden)
      atomic.push(hidden)
    } else if (mark.kind === "listItem") {
      const indent = `--list-indent: ${mark.indentColumns * LIST_INDENT_COLUMN_EM}em`
      decorations.push(Decoration.line({ class: "cm-list-line", attributes: { style: indent } }).range(mark.from))
      if (mark.markerFrom > mark.from)
        decorations.push(Decoration.mark({ class: "cm-list-indent" }).range(mark.from, mark.markerFrom))
      decorations.push(
        Decoration.mark({ class: "cm-list-marker text-muted-foreground", inclusiveStart: true }).range(
          mark.markerFrom,
          mark.to,
        ),
      )
    } else if (mark.kind === "quoteLine") {
      decorations.push(Decoration.line({ class: "cm-quote-line" }).range(mark.from))
    } else if (mark.kind === "rule") {
      decorations.push(Decoration.replace({ widget: rule }).range(mark.from, mark.to))
    } else if (mark.kind === "fenceLine") {
      const edges = [mark.first && "rounded-t-md", mark.last && "rounded-b-md"].filter(Boolean).join(" ")
      decorations.push(Decoration.line({ class: `cm-fence-line bg-muted font-mono ${edges}` }).range(mark.from))
    } else if (mark.kind === "fenceCode") {
      if (cachedFenceRanges !== null) continue
      const key = `${config.codeTheme ?? config.scheme}\0${mark.language}`
      const highlighter = highlighters.get(key)
      if (highlighter === undefined) {
        if (!unknownLanguages.has(key)) {
          const waiting = waitingViews.get(key)
          if (waiting !== undefined) {
            waiting.add(view)
          } else {
            const views = new Set<EditorView>([view])
            waitingViews.set(key, views)
            void highlighterFor(config.codeTheme, config.scheme, mark.language).then((loaded) => {
              const subscribers = waitingViews.get(key)
              waitingViews.delete(key)
              if (loaded === null) {
                markUnknownLanguage(key)
                return
              }
              unknownLanguages.delete(key)
              highlighters.set(key, loaded)
              for (const waitingView of subscribers ?? []) {
                if (!destroyedViews.has(waitingView)) waitingView.dispatch({ effects: redraw.of(null) })
              }
            })
          }
        }
        continue
      }
      let offset = mark.from
      for (const run of codeRuns(highlighter, mark.code, mark.language)) {
        if (run.color && run.text !== "") {
          fenceRanges.push(
            Decoration.mark({ attributes: { style: `color: ${run.color}` } }).range(offset, offset + run.text.length),
          )
        }
        offset += run.text.length
      }
    } else if (mark.to > mark.from)
      decorations.push(Decoration.mark({ class: markClass[mark.kind] }).range(mark.from, mark.to))
  }

  for (const range of fenceRanges) decorations.push(range)

  const lone = chips.length === 1 && chips[0]!.from === 0 && text.slice(chips[0]!.to) === " "
  const hint =
    text === ""
      ? config.placeholder
      : lone
        ? (config.commands.find((command) => command.trigger + command.name === text.trim())?.argumentHint ?? "")
        : ""
  if (hint !== "")
    decorations.push(
      Decoration.line({
        attributes: { "data-placeholder": hint },
        class: text === "" ? placeholderBefore : placeholderAfter,
      }).range(0),
    )
  return {
    decorations: Decoration.set(decorations, true),
    atomic: Decoration.set(atomic, true),
    fenceRanges,
  }
}

const marksPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    atomic: DecorationSet
    fenceRanges: ReadonlyArray<Range<Decoration>>
    readonly view: EditorView

    constructor(view: EditorView) {
      this.view = view
      ;({ decorations: this.decorations, atomic: this.atomic, fenceRanges: this.fenceRanges } = build(view, null))
    }

    update(update: ViewUpdate) {
      // FIXME: CodeMirror ends an IME composition when decorations next to its text are redrawn
      if (update.view.composing) {
        this.decorations = this.decorations.map(update.changes)
        this.atomic = this.atomic.map(update.changes)
        return
      }
      const configured = update.transactions.some((transaction) =>
        transaction.effects.some((effect) => effect.is(setConfig) || effect.is(redraw)),
      )
      if (update.docChanged || configured) {
        ;({
          decorations: this.decorations,
          atomic: this.atomic,
          fenceRanges: this.fenceRanges,
        } = build(update.view, null))
      } else if (update.selectionSet) {
        ;({
          decorations: this.decorations,
          atomic: this.atomic,
          fenceRanges: this.fenceRanges,
        } = build(update.view, this.fenceRanges))
      }
    }

    destroy() {
      destroyedViews.add(this.view)
      for (const views of waitingViews.values()) views.delete(this.view)
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: {
      compositionstart: (_, view) => {
        view.dom.dataset.composing = ""
      },
      compositionend: (_, view) => {
        delete view.dom.dataset.composing
        requestAnimationFrame(() => {
          if (!destroyedViews.has(view)) view.dispatch({ effects: redraw.of(null) })
        })
      },
    },
    provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? Decoration.none),
  },
)

export function atomicBefore(view: EditorView, pos: number) {
  let found: { from: number; to: number } | null = null
  view.plugin(marksPlugin)?.atomic.between(pos - 1, pos, (from, to) => {
    if (to === pos) found = { from, to }
  })
  return found as { from: number; to: number } | null
}

const caretAfterQuoteMarker = EditorState.transactionFilter.of((transaction) => {
  if (!transaction.docChanged && !transaction.selection) return transaction
  const { main } = transaction.newSelection
  if (!main.empty) return transaction
  const line = transaction.newDoc.lineAt(main.head)
  if (main.head !== line.from || !line.text.startsWith("> ")) return transaction
  const contentStart = quoteContentStart(transaction.newDoc.toString(), main.head)
  return contentStart === null ? transaction : [transaction, { selection: { anchor: contentStart }, sequential: true }]
})

const leaveQuoteBackward = (view: EditorView) => {
  const { main } = view.state.selection
  if (!main.empty) return false
  const line = view.state.doc.lineAt(main.head)
  if (line.from === 0 || !line.text.startsWith("> ") || main.head !== line.from + 2) return false
  const atContentStart = main.head === quoteContentStart(view.state.doc.toString(), line.from)
  if (!atContentStart) return false
  view.dispatch({ selection: { anchor: line.from - 1 }, scrollIntoView: true, userEvent: "select" })
  return true
}

const quoteKeys = keymap.of([
  { key: "ArrowLeft", run: leaveQuoteBackward },
  { key: "Ctrl-ArrowLeft", mac: "Alt-ArrowLeft", run: leaveQuoteBackward },
  { mac: "Ctrl-b", run: leaveQuoteBackward },
])

const layout = EditorView.theme({
  "&": { maxHeight: "15rem", minHeight: "calc(1lh + 1rem)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit", scrollbarGutter: "stable" },
  ".cm-content": {
    padding: "0.5rem 0.625rem",
    minWidth: "0",
    minHeight: "calc(1lh + 1rem)",
    caretColor: "currentColor",
  },
  ".cm-line": { padding: "0" },
  ".cm-line.cm-fence-line": { margin: "0 -0.25rem", padding: "0 0.25rem" },
  ".cm-line.cm-list-line": { paddingInlineStart: listTextStart, textIndent: `calc(-1 * ${listTextStart})` },
  ".cm-list-indent, .cm-list-marker": { display: "inline-block", textIndent: "0", whiteSpace: "pre" },
  ".cm-list-indent": { width: "var(--list-indent)" },
  ".cm-list-marker": { minWidth: LIST_MARKER_WIDTH, textAlign: "end" },
  ".cm-line.cm-quote-line": {
    borderInlineStart: "0.13em solid var(--muted-foreground)",
    paddingInlineStart: "0.75em",
  },
  "&[data-composing] [data-placeholder]::before, &[data-composing] [data-placeholder]::after": { content: "none" },
})

export const composerSyntax: Extension = [
  configField,
  marksPlugin,
  caretAfterQuoteMarker,
  quoteKeys,
  layout,
  EditorView.lineWrapping,
]
