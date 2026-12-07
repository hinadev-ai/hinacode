import { useState, useTransition } from "react"
import type { PullRequestComment } from "../../../shared/domain.ts"
import { formatRelativeTime } from "../../lib/relativeTime.ts"
import { useNow } from "../../lib/useNow.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { getLocale } from "../../paraglide/runtime.js"
import { Markdown } from "../Markdown.tsx"
import { Badge } from "../ui/badge.tsx"
import { Button } from "../ui/button.tsx"
import { TrashIcon } from "@hinacode/icons"

const LONG_TEXT = 600

export function FoldedMarkdown({
  text,
  className,
  foldedClassName,
}: {
  text: string
  className: string
  foldedClassName: string
}) {
  const [expanded, setExpanded] = useState(false)
  const [, startTransition] = useTransition()
  const long = text.length > LONG_TEXT
  return (
    <>
      <Markdown
        text={text}
        className={cn(className, long && !expanded && cn("overflow-hidden mask-b-from-50%", foldedClassName))}
      />
      {long && (
        <Button
          variant="link"
          size="xs"
          className="self-start px-0"
          aria-expanded={expanded}
          onClick={() => startTransition(() => setExpanded(!expanded))}
        >
          {expanded ? m.pr_comment_less() : m.pr_comment_more()}
        </Button>
      )}
    </>
  )
}

export function RelativeTime({ at }: { at: string }) {
  const now = useNow()
  const locale = getLocale()
  return (
    <time dateTime={at} title={new Date(at).toLocaleString(locale, { dateStyle: "long", timeStyle: "short" })}>
      {formatRelativeTime(at, now, locale)}
    </time>
  )
}

export const commentLocation = ({ location }: PullRequestComment) =>
  location && `${location.path}${location.line === null ? "" : `:${location.line}`}`

export function Comment({
  comment,
  showLocation = true,
  onDelete,
}: {
  comment: PullRequestComment
  showLocation?: boolean
  onDelete?: () => void
}) {
  const where = showLocation && commentLocation(comment)

  return (
    <li
      className={cn(
        "flex flex-col gap-1.5",
        comment.authorKind === "bot" &&
          "opacity-70 transition-opacity duration-200 ease-out focus-within:opacity-100 hover:opacity-100",
      )}
    >
      <header className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 truncate font-medium text-foreground">{comment.author}</span>
        {comment.authorKind === "bot" && (
          <Badge variant="secondary" className="h-4 px-1.5 text-[0.625rem]">
            {m.pr_comment_bot()}
          </Badge>
        )}
        {comment.pending && (
          <Badge variant="outline" className="h-4 px-1.5 text-[0.625rem]">
            {m.pr_comment_pending()}
          </Badge>
        )}
        <a
          href={comment.url}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          <RelativeTime at={comment.createdAt} />
        </a>
        {onDelete && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="ms-auto"
            aria-label={m.pr_comment_delete_draft()}
            title={m.pr_comment_delete_draft()}
            onClick={onDelete}
          >
            <TrashIcon aria-hidden />
          </Button>
        )}
      </header>
      {where && (
        <p className="truncate font-mono text-xs text-muted-foreground" title={where}>
          {where}
        </p>
      )}
      <FoldedMarkdown text={comment.body} className="prose-sm text-xs" foldedClassName="max-h-32" />
    </li>
  )
}
