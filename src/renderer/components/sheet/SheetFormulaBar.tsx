import { FeedbackIcon } from "@hinacode/icons"
import { type KeyboardEvent, useRef, useState } from "react"
import { RiFunctions, RiLayoutTop2Line } from "react-icons/ri"
import { m } from "../../paraglide/messages.js"
import { cn } from "../../lib/utils.ts"
import { Button } from "../ui/button.tsx"
import type { SheetSaveStatus } from "./sheetSync.ts"

export type SheetCellTarget = { readonly tabId: string; readonly address: string }

type FormulaEdit = { readonly target: SheetCellTarget; readonly original: string; readonly draft: string }

const statusText = (status: SheetSaveStatus) => {
  switch (status.type) {
    case "saved":
      return m.documents_saved()
    case "dirty":
    case "saving":
    case "conflict":
      return m.documents_saving()
    case "failed":
      return m.documents_save_failed({ message: status.message })
  }
}

export function SheetFormulaBar({
  activeTabId,
  rangeLabel,
  formulaValue,
  stale,
  frozenRows,
  openComments,
  commentsOpen,
  agentEditCount,
  status,
  onJumpToRange,
  onCommitFormula,
  onToggleFreezeHeader,
  onToggleComments,
  onClearAgentEdits,
  onRetrySave,
}: {
  activeTabId: string
  rangeLabel: string
  formulaValue: string
  stale: boolean
  frozenRows: number
  openComments: number
  commentsOpen: boolean
  agentEditCount: number
  status: SheetSaveStatus
  onJumpToRange: (range: string) => void
  onCommitFormula: (target: SheetCellTarget, value: string) => void
  onToggleFreezeHeader: () => void
  onToggleComments: () => void
  onClearAgentEdits: () => void
  onRetrySave: () => void
}) {
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const formulaEdit = useRef<FormulaEdit | null>(null)
  const [formulaDraft, setFormulaDraft] = useState<string | null>(null)

  const displayedName = nameDraft ?? rangeLabel
  const displayedFormula = formulaDraft ?? formulaValue

  const onNameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter") {
      event.preventDefault()
      const target = displayedName.trim()
      setNameDraft(null)
      if (target !== "") onJumpToRange(target)
      event.currentTarget.blur()
    }
    if (event.key === "Escape") {
      event.preventDefault()
      setNameDraft(null)
      event.currentTarget.blur()
    }
  }

  const editFormula = (edit: FormulaEdit | null) => {
    formulaEdit.current = edit
    setFormulaDraft(edit?.draft ?? null)
  }

  const startFormula = () => {
    const [address = rangeLabel] = rangeLabel.split(":")
    editFormula({ target: { tabId: activeTabId, address }, original: formulaValue, draft: formulaValue })
  }

  const finishFormula = () => {
    const edit = formulaEdit.current
    editFormula(null)
    if (edit !== null && edit.draft !== edit.original) onCommitFormula(edit.target, edit.draft)
  }

  const onFormulaKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key !== "Enter" && event.key !== "Escape") return
    event.preventDefault()
    if (event.key === "Escape") editFormula(null)
    event.currentTarget.blur()
  }

  return (
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border bg-background px-2">
      <input
        type="text"
        value={displayedName}
        onFocus={(event) => {
          setNameDraft(rangeLabel)
          event.currentTarget.select()
        }}
        onChange={(event) => setNameDraft(event.target.value)}
        onBlur={() => setNameDraft(null)}
        onKeyDown={onNameKeyDown}
        aria-label={m.sheet_name_box_label()}
        className="h-7 w-18 shrink-0 rounded-md border border-transparent bg-muted/50 px-2 text-center font-mono text-xs text-foreground tabular-nums outline-none hover:border-border focus-visible:border-ring focus-visible:bg-background focus-visible:ring-2 focus-visible:ring-ring/40"
      />
      <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <RiFunctions aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          type="text"
          value={displayedFormula}
          onFocus={startFormula}
          onChange={(event) => {
            if (formulaEdit.current !== null) editFormula({ ...formulaEdit.current, draft: event.target.value })
          }}
          onBlur={finishFormula}
          onKeyDown={onFormulaKeyDown}
          aria-label={m.sheet_formula_bar_label()}
          placeholder={m.sheet_formula_bar_placeholder()}
          className="h-7 min-w-0 flex-1 rounded-md bg-transparent px-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:bg-muted/40"
        />
      </div>
      {stale && <span className="shrink-0 text-2xs text-muted-foreground">{m.sheet_result_may_be_old()}</span>}
      {agentEditCount > 0 && (
        <button
          type="button"
          onClick={onClearAgentEdits}
          title={m.sheet_clear_agent_highlights()}
          className="hidden shrink-0 items-center gap-1 rounded-full bg-attention/15 px-2 py-0.5 text-2xs font-medium text-attention transition-colors outline-none hover:bg-attention/25 focus-visible:ring-2 focus-visible:ring-ring @md:inline-flex"
        >
          <span className="tabular-nums">{m.sheet_agent_edited({ count: agentEditCount })}</span>
        </button>
      )}
      <span
        className={cn(
          "hidden shrink-0 text-2xs @lg:inline",
          status.type === "failed" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {status.type === "failed" ? <span role="alert">{statusText(status)}</span> : statusText(status)}
      </span>
      {status.type === "failed" && (
        <Button variant="ghost" size="xs" action={onRetrySave}>
          {m.sidebar_retry()}
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-pressed={frozenRows > 0}
        aria-label={frozenRows > 0 ? m.sheet_unfreeze_header() : m.sheet_freeze_header()}
        title={frozenRows > 0 ? m.sheet_unfreeze_header() : m.sheet_freeze_header()}
        className="aria-pressed:bg-muted aria-pressed:text-foreground"
        action={onToggleFreezeHeader}
      >
        <RiLayoutTop2Line aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="xs"
        aria-pressed={commentsOpen}
        aria-label={m.comments_title()}
        title={m.comments_title()}
        className="shrink-0 aria-pressed:bg-muted"
        action={onToggleComments}
      >
        <FeedbackIcon aria-hidden />
        {openComments > 0 && <span className="text-muted-foreground tabular-nums">{openComments}</span>}
      </Button>
    </div>
  )
}
