import { RiDoubleQuotesL } from "react-icons/ri"
import type { ReplyQuote } from "../lib/replyQuote.ts"
import { m } from "../paraglide/messages.js"
import { Button } from "./ui/button.tsx"
import { CloseIcon } from "@hinacode/icons"

export function PendingQuote({ quote, onRemove }: { quote: ReplyQuote; onRemove: () => void }) {
  return (
    <span
      title={quote.text}
      className="flex h-7 max-w-64 items-center gap-1.5 rounded-lg bg-muted pr-0.5 pl-2 text-xs text-foreground"
    >
      <RiDoubleQuotesL aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{quote.text}</span>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        onClick={onRemove}
        aria-label={m.quote_remove({ text: quote.text.slice(0, 40) })}
      >
        <CloseIcon aria-hidden />
      </Button>
    </span>
  )
}
