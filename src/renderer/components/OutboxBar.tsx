import { useState } from "react"
import { toast } from "sonner"
import { useShallow } from "zustand/react/shallow"
import { ClockIcon, CloseIcon, PencilIcon, RefreshIcon } from "@hinacode/icons"
import { accessToSend } from "../../shared/accessChanges.ts"
import { checkoutRef } from "../../shared/domain.ts"
import { mayHaveArrived, needsChoice, type OutboxMessage } from "../../shared/outbox.ts"
import { environmentName, isStale, useClouds } from "../lib/environments.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { holdLocalFile } from "../lib/localFiles.ts"
import { useDebouncedValue } from "../lib/useDebouncedValue.ts"
import { m } from "../paraglide/messages.js"
import { useDrafts } from "../stores/drafts.ts"
import { outbox, useOutbox } from "../stores/outbox.ts"
import { selectThread, useThreads } from "../stores/threads.ts"
import { ActivityRow } from "./ActivityRow.tsx"
import { QueueAction } from "./QueueBar.tsx"
import { FieldError } from "./ui/field.tsx"

const SHOWN_AFTER_MS = 1000

const summaryOf = ({ text, attachments, files }: OutboxMessage) =>
  text.trim() || m.queue_attachments({ count: attachments.length + files.length })

const problemOf = ({ status }: OutboxMessage) => {
  if (status.type !== "failed") return m.outbox_maybe_sent()
  switch (status.reason) {
    case "archived":
      return m.outbox_archived()
    case "reset":
      return m.outbox_reset()
    case "gone":
      return m.outbox_gone()
    case "access":
      return m.outbox_access()
    case "stopped":
      return m.outbox_stopped()
    case "refused":
      return m.outbox_refused({ message: status.message })
  }
}

const retryLabel = ({ status }: OutboxMessage) =>
  status.type === "failed" && status.reason === "refused" ? m.outbox_retry() : m.outbox_send_anyway()

const hasDraft = (threadId: string) => {
  const draft = useDrafts.getState().byThreadId[threadId]
  return (
    draft !== undefined &&
    (draft.text.trim() !== "" || draft.attachments.length + draft.comments.length + draft.quotes.length > 0)
  )
}

const shownAccess = (threadId: string) => {
  const thread = selectThread(threadId)(useThreads.getState())
  return thread && accessToSend(thread)
}

const take = async (id: string) => {
  const message = await outbox.take(id)
  if (message !== null && mayHaveArrived(message)) toast(m.outbox_may_have_arrived())
  return message
}

export function OutboxBar({
  threadId,
  onEdit,
  onError,
}: {
  threadId: string
  onEdit?: () => void
  onError: (message: string) => void
}) {
  const messages = useOutbox(useShallow((state) => state.messages.filter((message) => message.threadId === threadId)))
  const sending = useOutbox((state) => state.sending)
  const clouds = useClouds()
  const machine = messages[0]?.machine
  const unreachable = isStale(clouds.find((cloud) => cloud.id === machine))
  const slow = useDebouncedValue(messages.length > 0, SHOWN_AFTER_MS)
  const stuck = messages.some((message) => needsChoice(message) && !sending.has(message.id))
  if (machine === undefined || !(unreachable || stuck || slow)) return null

  const reporting = (work: () => Promise<unknown>) => async () => {
    try {
      await work()
    } catch (cause) {
      onError(errorMessage(cause))
    }
  }

  const edit = async (id: string, onEdit: () => void) => {
    if (hasDraft(threadId)) return onError(m.outbox_edit_blocked())
    const message = await take(id)
    if (message === null) return
    const { text, attachments, files, workspace } = message
    useDrafts.getState().restore(threadId, {
      text,
      attachments: [...attachments, ...files.map(holdLocalFile)],
      workspace: workspace && { mode: workspace.mode, ref: checkoutRef(workspace.target) },
      comments: [],
      quotes: [],
    })
    if (files.length > 0) toast(m.outbox_files_unsaved())
    onEdit()
  }

  const stateOf = (message: OutboxMessage) => {
    if (stuck) return m.outbox_blocked()
    if (unreachable) return m.outbox_waiting({ name: environmentName(message.machine, clouds) })
    return m.outbox_sending()
  }

  return (
    <ul aria-label={m.outbox_label()}>
      {messages.map((message) => {
        const problem = needsChoice(message) && !sending.has(message.id) ? problemOf(message) : null
        return (
          <li key={message.id}>
            <ActivityRow
              actions={
                <>
                  {problem !== null && message === messages[0] && (
                    <QueueAction
                      icon={RefreshIcon}
                      label={retryLabel(message)}
                      action={reporting(() => outbox.retry(message.id, shownAccess(threadId)))}
                    />
                  )}
                  {!sending.has(message.id) && (
                    <>
                      {onEdit !== undefined && (
                        <QueueAction
                          icon={PencilIcon}
                          label={m.outbox_edit()}
                          action={reporting(() => edit(message.id, onEdit))}
                        />
                      )}
                      <QueueAction
                        icon={CloseIcon}
                        label={m.outbox_remove()}
                        action={reporting(() => take(message.id))}
                      />
                    </>
                  )}
                </>
              }
            >
              <ClockIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-foreground" title={summaryOf(message)}>
                  {summaryOf(message)}
                </span>
                {problem === null ? (
                  <span className="block truncate">{stateOf(message)}</span>
                ) : (
                  <span role="alert" className="line-clamp-2 wrap-break-word text-destructive">
                    {problem}
                  </span>
                )}
              </span>
            </ActivityRow>
          </li>
        )
      })}
    </ul>
  )
}

export function MissingThread({ threadId }: { threadId: string }) {
  const machine = useOutbox((state) => state.messages.find((message) => message.threadId === threadId)?.machine)
  const clouds = useClouds()
  const [error, setError] = useState<string | null>(null)
  if (machine === undefined) return <p className="m-auto text-sm text-muted-foreground">{m.thread_not_found()}</p>
  return (
    <div className="m-auto flex w-full max-w-md flex-col gap-3 px-6">
      <p className="text-sm text-balance text-muted-foreground">
        {m.outbox_unlisted({ name: environmentName(machine, clouds) })}
      </p>
      <OutboxBar threadId={threadId} onError={setError} />
      {error !== null && <FieldError>{error}</FieldError>}
    </div>
  )
}
