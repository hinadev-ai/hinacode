import { ChatIcon, MoreIcon } from "@hinacode/icons"
import { type KeyboardEvent as ReactKeyboardEvent, startTransition, useState, useTransition } from "react"
import {
  RiAlignCenter,
  RiAlignLeft,
  RiAlignRight,
  RiArrowUpLine,
  RiBold,
  RiFontColor,
  RiGridLine,
  RiItalic,
  RiPaintFill,
  RiPercentLine,
  RiStrikethrough,
  RiTextWrap,
  RiUnderline,
} from "react-icons/ri"
import { toast } from "sonner"
import type { SheetAlign, SheetCellFormat } from "../../../shared/artifact.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx"
import { Textarea } from "../ui/textarea.tsx"

export type SheetSelectionFormat = SheetCellFormat & {
  readonly isNumeric: boolean
}

export type SheetFormatAction =
  | { readonly kind: "bold" }
  | { readonly kind: "italic" }
  | { readonly kind: "underline" }
  | { readonly kind: "strikethrough" }
  | { readonly kind: "align"; readonly value: SheetAlign }
  | { readonly kind: "color"; readonly value: string | null }
  | { readonly kind: "fill"; readonly value: string | null }
  | { readonly kind: "border" }
  | { readonly kind: "number"; readonly pattern: string }
  | { readonly kind: "decimals"; readonly delta: 1 | -1 }
  | { readonly kind: "fontSize"; readonly size: number }
  | { readonly kind: "wrap" }
  | { readonly kind: "insertRowAbove" }
  | { readonly kind: "insertRowBelow" }
  | { readonly kind: "deleteRow" }
  | { readonly kind: "insertColLeft" }
  | { readonly kind: "insertColRight" }
  | { readonly kind: "deleteCol" }
  | { readonly kind: "clearFormat" }

const TEXT_SWATCHES: ReadonlyArray<string> = [
  "#18181b",
  "#52525b",
  "#dc2626",
  "#ea580c",
  "#ca8a04",
  "#16a34a",
  "#2563eb",
  "#7c3aed",
]

const FILL_SWATCHES: ReadonlyArray<string> = [
  "#f4f4f5",
  "#fee2e2",
  "#ffedd5",
  "#fef9c3",
  "#dcfce7",
  "#dbeafe",
  "#ede9fe",
  "#fce7f3",
]

const FONT_SIZES: ReadonlyArray<number> = [9, 10, 11, 12, 14, 16, 18, 24]

const focusOnMount = (element: HTMLTextAreaElement | null) => element?.focus()

const alignIcon = (align: SheetAlign | undefined) => {
  if (align === "center") return <RiAlignCenter aria-hidden className="size-3.5" />
  if (align === "right") return <RiAlignRight aria-hidden className="size-3.5" />
  return <RiAlignLeft aria-hidden className="size-3.5" />
}

export function SheetFormatDock({
  tabName,
  rangeLabel,
  format,
  askOpen,
  onAskOpenChange,
  onAction,
  onAskSubmit,
}: {
  tabName: string
  rangeLabel: string
  format: SheetSelectionFormat
  askOpen: boolean
  onAskOpenChange: (open: boolean) => void
  onAction: (action: SheetFormatAction) => void
  onAskSubmit: (body: string) => Promise<void>
}) {
  const [body, setBody] = useState("")
  const [sending, startSending] = useTransition()
  const [textColorOpen, setTextColorOpen] = useState(false)
  const [fillColorOpen, setFillColorOpen] = useState(false)
  const trimmed = body.trim()

  const send = async () => {
    if (trimmed === "") return
    try {
      await onAskSubmit(trimmed)
      setBody("")
      onAskOpenChange(false)
    } catch (cause) {
      toast.error(m.sheet_ask_failed({ message: errorMessage(cause) }))
    }
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      event.currentTarget.form?.requestSubmit()
    }
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      onAskOpenChange(false)
    }
  }

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-2.5 z-20 flex flex-col items-center gap-1.5 px-2">
      {askOpen && (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (!sending) startSending(send)
          }}
          className="pointer-events-auto flex w-full max-w-md flex-col gap-1.5 rounded-xl border border-border bg-popover p-2 shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="truncate font-mono text-2xs text-muted-foreground">
              {tabName}!{rangeLabel}
            </span>
          </div>
          <div className="flex items-end gap-1.5">
            <Textarea
              ref={focusOnMount}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              onKeyDown={onKeyDown}
              readOnly={sending}
              aria-label={m.sheet_ask_label()}
              placeholder={m.sheet_ask_placeholder()}
              className="max-h-28 min-h-8 flex-1 resize-none border-0 bg-transparent p-1 text-xs shadow-none focus-visible:ring-0"
            />
            <Button
              type="submit"
              size="icon-sm"
              disabled={trimmed === "" || sending}
              aria-label={m.sheet_ask_send()}
              title={m.sheet_ask_send()}
            >
              <RiArrowUpLine aria-hidden className="size-3.5" />
            </Button>
          </div>
        </form>
      )}
      <div
        role="toolbar"
        aria-label={m.sheet_toolbar_label()}
        className="pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-xl border border-border bg-popover/95 px-1.5 py-1 shadow-md backdrop-blur-sm"
      >
        <Button
          variant="ghost"
          size="icon-sm"
          aria-pressed={format.bold === true}
          aria-label={m.sheet_format_bold()}
          title={m.sheet_format_bold()}
          className="size-7 shrink-0 aria-pressed:bg-muted"
          action={() => onAction({ kind: "bold" })}
        >
          <RiBold aria-hidden className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-pressed={format.italic === true}
          aria-label={m.sheet_format_italic()}
          title={m.sheet_format_italic()}
          className="size-7 shrink-0 aria-pressed:bg-muted"
          action={() => onAction({ kind: "italic" })}
        >
          <RiItalic aria-hidden className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-pressed={format.underline === true}
          aria-label={m.sheet_format_underline()}
          title={m.sheet_format_underline()}
          className="size-7 shrink-0 aria-pressed:bg-muted"
          action={() => onAction({ kind: "underline" })}
        >
          <RiUnderline aria-hidden className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-pressed={format.strikethrough === true}
          aria-label={m.sheet_format_strike()}
          title={m.sheet_format_strike()}
          className="hidden size-7 shrink-0 aria-pressed:bg-muted @sm:inline-flex"
          action={() => onAction({ kind: "strikethrough" })}
        >
          <RiStrikethrough aria-hidden className="size-3.5" />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={m.sheet_format_align()}
                title={m.sheet_format_align()}
                className="size-7 shrink-0"
              />
            }
          >
            {alignIcon(format.align)}
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="center">
            <DropdownMenuItem onClick={() => onAction({ kind: "align", value: "left" })}>
              <RiAlignLeft aria-hidden className="size-3.5" />
              {m.sheet_align_left()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction({ kind: "align", value: "center" })}>
              <RiAlignCenter aria-hidden className="size-3.5" />
              {m.sheet_align_center()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction({ kind: "align", value: "right" })}>
              <RiAlignRight aria-hidden className="size-3.5" />
              {m.sheet_align_right()}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Popover open={textColorOpen} onOpenChange={setTextColorOpen}>
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={m.sheet_format_text_color()}
                title={m.sheet_format_text_color()}
                className="size-7 shrink-0"
              />
            }
          >
            <span className="flex flex-col items-center">
              <RiFontColor aria-hidden className="size-3.5" />
              {format.color !== undefined && (
                <span className="h-0.5 w-3 rounded-full" style={{ backgroundColor: format.color }} />
              )}
            </span>
          </PopoverTrigger>
          <PopoverContent side="top" className="w-auto p-2">
            <div className="grid grid-cols-4 gap-1.5">
              {TEXT_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  aria-label={swatch}
                  onClick={() => {
                    onAction({ kind: "color", value: swatch })
                    startTransition(() => setTextColorOpen(false))
                  }}
                  className="size-5 rounded-full ring-1 ring-border transition-transform hover:scale-110"
                  style={{ backgroundColor: swatch }}
                />
              ))}
            </div>
            <Button
              variant="ghost"
              size="xs"
              className="mt-1.5 w-full"
              action={() => {
                onAction({ kind: "color", value: null })
                setTextColorOpen(false)
              }}
            >
              {m.sheet_color_reset()}
            </Button>
          </PopoverContent>
        </Popover>

        <Popover open={fillColorOpen} onOpenChange={setFillColorOpen}>
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={m.sheet_format_fill()}
                title={m.sheet_format_fill()}
                className="size-7 shrink-0"
              />
            }
          >
            <span className="flex flex-col items-center">
              <RiPaintFill aria-hidden className="size-3.5" />
              {format.fill !== undefined && (
                <span className="h-0.5 w-3 rounded-full" style={{ backgroundColor: format.fill }} />
              )}
            </span>
          </PopoverTrigger>
          <PopoverContent side="top" className="w-auto p-2">
            <div className="grid grid-cols-4 gap-1.5">
              {FILL_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  aria-label={swatch}
                  onClick={() => {
                    onAction({ kind: "fill", value: swatch })
                    startTransition(() => setFillColorOpen(false))
                  }}
                  className="size-5 rounded-full ring-1 ring-border transition-transform hover:scale-110"
                  style={{ backgroundColor: swatch }}
                />
              ))}
            </div>
            <Button
              variant="ghost"
              size="xs"
              className="mt-1.5 w-full"
              action={() => {
                onAction({ kind: "fill", value: null })
                setFillColorOpen(false)
              }}
            >
              {m.sheet_color_reset()}
            </Button>
          </PopoverContent>
        </Popover>

        <Button
          variant="ghost"
          size="icon-sm"
          aria-pressed={format.border === true}
          aria-label={m.sheet_format_border()}
          title={m.sheet_format_border()}
          className="hidden size-7 shrink-0 aria-pressed:bg-muted @sm:inline-flex"
          action={() => onAction({ kind: "border" })}
        >
          <RiGridLine aria-hidden className="size-3.5" />
        </Button>

        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="xs"
                aria-label={m.sheet_format_number()}
                title={m.sheet_format_number()}
                className="h-7 shrink-0 px-1.5 font-mono text-2xs tabular-nums"
              />
            }
          >
            123
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="center">
            <DropdownMenuItem onClick={() => onAction({ kind: "number", pattern: "General" })}>
              {m.sheet_numfmt_auto()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction({ kind: "number", pattern: "@" })}>
              {m.sheet_numfmt_text()}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onAction({ kind: "number", pattern: "#,##0" })}>
              {m.sheet_numfmt_integer()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction({ kind: "number", pattern: "#,##0.00" })}>
              {m.sheet_numfmt_decimal()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction({ kind: "number", pattern: "$#,##0" })}>
              {m.sheet_numfmt_currency()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction({ kind: "number", pattern: "0.0%" })}>
              {m.sheet_numfmt_percent()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction({ kind: "number", pattern: "yyyy-mm-dd" })}>
              {m.sheet_numfmt_date()}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {format.isNumeric ? (
          <>
            <Button
              variant="ghost"
              size="xs"
              aria-label={m.sheet_decimals_decrease()}
              title={m.sheet_decimals_decrease()}
              className="hidden h-7 shrink-0 px-1.5 font-mono text-2xs @md:inline-flex"
              action={() => onAction({ kind: "decimals", delta: -1 })}
            >
              .0
            </Button>
            <Button
              variant="ghost"
              size="xs"
              aria-label={m.sheet_decimals_increase()}
              title={m.sheet_decimals_increase()}
              className="hidden h-7 shrink-0 px-1.5 font-mono text-2xs @md:inline-flex"
              action={() => onAction({ kind: "decimals", delta: 1 })}
            >
              .00
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={m.sheet_numfmt_currency()}
              title={m.sheet_numfmt_currency()}
              className="hidden size-7 shrink-0 font-mono text-xs @md:inline-flex"
              action={() => onAction({ kind: "number", pattern: "$#,##0" })}
            >
              $
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={m.sheet_numfmt_percent()}
              title={m.sheet_numfmt_percent()}
              className="hidden size-7 shrink-0 @md:inline-flex"
              action={() => onAction({ kind: "number", pattern: "0.0%" })}
            >
              <RiPercentLine aria-hidden className="size-3.5" />
            </Button>
          </>
        ) : (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-label={m.sheet_format_font_size()}
                    title={m.sheet_format_font_size()}
                    className="hidden h-7 shrink-0 px-1.5 text-2xs tabular-nums @md:inline-flex"
                  />
                }
              >
                {format.fontSize ?? 11}
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="center">
                {FONT_SIZES.map((size) => (
                  <DropdownMenuItem key={size} onClick={() => onAction({ kind: "fontSize", size })}>
                    <span className="tabular-nums">{size}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-pressed={format.wrap === "wrap"}
              aria-label={m.sheet_format_wrap()}
              title={m.sheet_format_wrap()}
              className="hidden size-7 shrink-0 aria-pressed:bg-muted @md:inline-flex"
              action={() => onAction({ kind: "wrap" })}
            >
              <RiTextWrap aria-hidden className="size-3.5" />
            </Button>
          </>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={m.sheet_more_actions()}
                title={m.sheet_more_actions()}
                className="size-7 shrink-0"
              />
            }
          >
            <MoreIcon aria-hidden className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end">
            <DropdownMenuItem onClick={() => onAction({ kind: "insertRowAbove" })}>
              {m.sheet_insert_row_above()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction({ kind: "insertRowBelow" })}>
              {m.sheet_insert_row_below()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction({ kind: "deleteRow" })}>{m.sheet_delete_row()}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onAction({ kind: "insertColLeft" })}>
              {m.sheet_insert_col_left()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction({ kind: "insertColRight" })}>
              {m.sheet_insert_col_right()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction({ kind: "deleteCol" })}>{m.sheet_delete_col()}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onAction({ kind: "clearFormat" })}>
              {m.sheet_clear_formatting()}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />

        <Button
          variant={askOpen ? "default" : "ghost"}
          size="xs"
          aria-pressed={askOpen}
          aria-label={m.sheet_ask_button()}
          title={m.sheet_ask_button()}
          className={cn("h-7 shrink-0 gap-1.5 px-2", !askOpen && "text-foreground")}
          action={() => onAskOpenChange(!askOpen)}
        >
          <ChatIcon aria-hidden className="size-3.5" />
          <span className="hidden @lg:inline">{m.sheet_ask_button()}</span>
        </Button>
      </div>
    </div>
  )
}
