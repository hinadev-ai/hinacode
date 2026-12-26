import { useAtomValue } from "@effect/atom-react"
import { useAutoAnimate } from "@formkit/auto-animate/react"
import { listMotion } from "../lib/listMotion.ts"
import { isThreadBusy, type QueuedMessage, type Thread } from "../../shared/domain.ts"
import { providerInfo } from "../../shared/providers.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { isPeerMessageId, parsePeerMessage, peerMessageSummary } from "../../shared/peerMessage.ts"
import { botProjectsAtom, callPromise } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { useDrafts } from "../stores/drafts.ts"
import { useDebouncedValue } from "../lib/useDebouncedValue.ts"
import { ActivityRow } from "./ActivityRow.tsx"
import { Button } from "./ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"
import { ClockIcon, CloseIcon, type IconComponent, PencilIcon, PlayIcon, ShieldIcon, SteerIcon } from "@hinacode/icons"

// oxlint-disable-next-line hinacode/no-comments
// Between two queued turns the runner reports the thread idle for about 100 ms before the next turn starts.
const PAUSE_DELAY_MS = 1000

const peerOf = (message: QueuedMessage) => (isPeerMessageId(message.id) ? parsePeerMessage(message.text) : null)

const summaryOf = (message: QueuedMessage) => {
  const peer = peerOf(message)
  if (peer !== null) return `${m.bot_event_peer_message({ project: peer.fromProject })}: ${peerMessageSummary(peer)}`
  return message.text.trim() || m.queue_attachments({ count: message.attachments.length })
}

export function QueueBar({
  thread,
  onEdit,
  onError,
}: {
  thread: Thread
  onEdit: () => void
  onError: (message: string) => void
}) {
  const [listRef] = useAutoAnimate<HTMLUListElement>(listMotion)
  const projects = useAtomValue(botProjectsAtom)
  const takesMessages = (id: string | null) => projects.find((project) => project.id === id)?.peerMessages === true
  const isHeld = (message: QueuedMessage) => {
    const peer = peerOf(message)
    if (peer === null) return false
    return !takesMessages(thread.projectId) || (peer.fromProjectId !== null && !takesMessages(peer.fromProjectId))
  }
  const idle = !isThreadBusy(thread.status) && !thread.queue.every(isHeld)
  const paused = useDebouncedValue(idle, PAUSE_DELAY_MS) && idle
  if (thread.queue.length === 0) return null

  const take = (id: string) => callPromise("threads.unqueue", { threadId: thread.id, id })

  const restore = (message: QueuedMessage) => {
    useDrafts.getState().restore(thread.id, {
      text: message.text,
      attachments: message.attachments,
      workspace: null,
      comments: [],
      quotes: [],
    })
    onEdit()
  }

  const sendNow = async (id: string) => {
    let message: QueuedMessage | null = null
    try {
      message = await take(id)
      if (message === null) return
      const { text, attachments } = message
      await callPromise("threads.steer", { threadId: thread.id, text, attachments, queuedId: id })
    } catch (cause) {
      if (message !== null) restore(message)
      onError(errorMessage(cause))
    }
  }

  const edit = async (id: string) => {
    try {
      const message = await take(id)
      if (message === null) return
      restore(message)
    } catch (cause) {
      onError(errorMessage(cause))
    }
  }

  const remove = async (id: string) => {
    try {
      await take(id)
    } catch (cause) {
      onError(errorMessage(cause))
    }
  }

  return (
    <>
      {paused && <p className="px-1 py-0.5 text-xs text-muted-foreground">{m.queue_paused()}</p>}
      <ul ref={listRef} aria-label={m.queue_label()}>
        {thread.queue.map((message) => (
          <li key={message.id}>
            <ActivityRow
              actions={
                <>
                  {!isPeerMessageId(message.id) && (
                    <>
                      {paused ? (
                        <QueueAction icon={PlayIcon} label={m.queue_send_now()} action={() => sendNow(message.id)} />
                      ) : (
                        providerInfo[thread.provider].steersRunningTurn && (
                          <QueueAction
                            icon={SteerIcon}
                            label={m.queue_steer_now()}
                            action={() => sendNow(message.id)}
                          />
                        )
                      )}
                      <QueueAction icon={PencilIcon} label={m.queue_edit()} action={() => edit(message.id)} />
                    </>
                  )}
                  <QueueAction icon={CloseIcon} label={m.queue_remove()} action={() => remove(message.id)} />
                </>
              }
            >
              {message.steer ? (
                <ShieldIcon aria-hidden className="size-3.5 shrink-0" />
              ) : (
                <ClockIcon aria-hidden className="size-3.5 shrink-0" />
              )}
              <span className="truncate text-foreground" title={summaryOf(message)}>
                {summaryOf(message)}
              </span>
              {isHeld(message) ? (
                <span className="shrink-0 text-muted-foreground">{m.queue_peer_held()}</span>
              ) : (
                message.steer && <span className="shrink-0 text-muted-foreground">{m.queue_after_approval()}</span>
              )}
            </ActivityRow>
          </li>
        ))}
      </ul>
    </>
  )
}

export function QueueAction({
  icon: Icon,
  label,
  action,
}: {
  icon: IconComponent
  label: string
  action: () => Promise<void>
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            action={action}
            className="text-muted-foreground"
          />
        }
      >
        <Icon aria-hidden />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
