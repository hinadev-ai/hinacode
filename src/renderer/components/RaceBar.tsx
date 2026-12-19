import { CheckIcon } from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { toast } from "sonner"
import { useShallow } from "zustand/react/shallow"
import type { Thread } from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { callPromise } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { useThreads } from "../stores/threads.ts"
import { ProviderIcon } from "./ProviderIcon.tsx"
import { StatusIndicator, useThreadRowState } from "./SidebarThreadList.tsx"
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "./ui/alert-dialog.tsx"
import { Button } from "./ui/button.tsx"

export function RaceBar({ thread }: { thread: Thread }) {
  const navigate = useNavigate()
  const contenders = useThreads(
    useShallow((state) => {
      if (!thread.raceId) return []
      return Object.values(state.byId)
        .filter((candidate) => candidate.raceId === thread.raceId && candidate.status !== "archived")
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    }),
  )

  if (!thread.raceId || contenders.length < 2) return null

  const pickWinner = async () => {
    try {
      const { winner, archived } = await callPromise("threads.pickRaceWinner", { threadId: thread.id })
      const store = useThreads.getState()
      store.upsert(winner)
      for (const retired of archived) store.upsert(retired)
      toast.success(m.race_winner_picked({ count: archived.length }))
    } catch (cause) {
      toast.error(m.race_pick_failed({ message: errorMessage(cause) }))
    }
  }

  return (
    <section
      aria-label={m.race_bar_label()}
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 bg-muted/30 px-3 py-1.5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1 rounded-lg bg-muted p-1">
        {contenders.map((candidate) => (
          <RaceContenderPill
            key={candidate.id}
            candidate={candidate}
            active={candidate.id === thread.id}
            onSelect={() => void navigate({ to: "/thread/$threadId", params: { threadId: candidate.id } })}
          />
        ))}
      </div>
      <AlertDialog key={thread.id}>
        <AlertDialogTrigger render={<Button variant="outline" size="sm" className="ms-1" />}>
          <CheckIcon aria-hidden />
          {m.race_pick_winner()}
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">{m.race_keep({ model: thread.model })}</AlertDialogTitle>
            <AlertDialogDescription>{m.race_warning()}</AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="flex flex-col gap-2 rounded-lg bg-muted/60 p-3 text-sm">
            {contenders
              .filter((candidate) => candidate.id !== thread.id)
              .map((candidate) => (
                <li key={candidate.id} className="flex items-center gap-2">
                  <ProviderIcon provider={candidate.provider} className="size-4 shrink-0" />
                  <span className="wrap-anywhere">{candidate.model}</span>
                </li>
              ))}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" action={pickWinner}>
              {m.race_confirm()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

function RaceContenderPill({
  candidate,
  active,
  onSelect,
}: {
  candidate: Thread
  active: boolean
  onSelect: () => void
}) {
  const state = useThreadRowState(candidate)
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      title={candidate.model}
      onClick={onSelect}
      className={cn(
        "inline-flex h-7 min-w-0 max-w-48 items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active
          ? "bg-background font-medium text-foreground shadow-xs ring-1 ring-border"
          : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      <ProviderIcon provider={candidate.provider} className="size-3.5 shrink-0" />
      <span className="truncate">{candidate.model}</span>
      <StatusIndicator state={state} />
    </button>
  )
}
