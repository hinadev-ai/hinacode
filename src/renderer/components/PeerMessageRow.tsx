import { useAtomValue } from "@effect/atom-react"
import { ChevronRightIcon } from "@hinacode/icons"
import { cn } from "cn"
import { type ReactNode, useState } from "react"
import { peerMessageSummary } from "../../shared/peerMessage.ts"
import { botProjectsAtom } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { ProjectMark } from "./ProjectMark.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.tsx"

const noIcon = { icon: null }

export function PeerMessageRow({
  projectId,
  label,
  body,
  note = null,
  noteWraps = false,
  children,
}: {
  projectId: string | null
  label: string
  body: string
  note?: string | null
  noteWraps?: boolean
  children: ReactNode
}) {
  const project = useAtomValue(botProjectsAtom).find(({ id }) => id === projectId)
  const [open, setOpen] = useState(false)
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        title={open ? m.bot_event_hide_detail() : m.bot_event_show_detail()}
        className="group/trigger flex min-h-7 w-full min-w-0 items-center gap-2.5 rounded-sm text-left text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ProjectMark project={project ?? noIcon} className="size-3.5" />
        <span className="max-w-[50%] shrink-0 truncate text-foreground">{label}</span>
        <span className="min-w-0 truncate text-xs">{peerMessageSummary({ body })}</span>
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 opacity-60 transition-[rotate,opacity] duration-150 ease-out group-hover/trigger:opacity-100 group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      {note !== null && (
        <p className={cn("ms-6 text-xs text-muted-foreground", noteWraps ? "wrap-break-word" : "truncate")}>{note}</p>
      )}
      <CollapsibleContent>
        <div className="ms-6 pb-1 text-sm leading-relaxed wrap-break-word whitespace-pre-wrap text-foreground">
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
