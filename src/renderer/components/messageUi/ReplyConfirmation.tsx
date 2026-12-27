import { cn } from "cn"
import {
  type KeyboardEvent,
  type MouseEvent,
  startTransition,
  use,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react"
import { errorMessage } from "../../lib/errorMessage.ts"
import { HoldTranscript } from "../../lib/followLatest.ts"
import { dismissReply, type ProposedReply, takeUnseenReply } from "../../lib/messageUi.ts"
import { callPromise } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"

const STILL_MS = 700
const END_SLACK_PX = 2

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))

const revealOnceMeasured = async (element: HTMLElement) => {
  await nextFrame()
  await nextFrame()
  element.scrollIntoView({ block: "center" })
}

const placeOf = (element: HTMLElement) => {
  const { x, y } = element.getBoundingClientRect()
  return `${Math.round(x)} ${Math.round(y)}`
}

const isPress = (event: Event) =>
  event.type === "pointerdown" || (event instanceof window.KeyboardEvent && ["Enter", " "].includes(event.key))

const useSendGuard = () => {
  const button = useRef<HTMLButtonElement>(null)
  const message = useRef<HTMLParagraphElement>(null)
  const stillPlace = useRef<string | null>(null)
  const [still, setStill] = useState(false)
  const [read, setRead] = useState(false)

  useEffect(() => {
    let place = ""
    let since = 0
    let frame = 0
    const watch = (now: number) => {
      frame = requestAnimationFrame(watch)
      if (button.current === null || message.current === null) return
      const current = placeOf(button.current)
      if (current !== place) {
        place = current
        since = now
      }
      stillPlace.current = now - since >= STILL_MS ? place : null
      setStill(stillPlace.current !== null)
      const { scrollHeight, scrollTop, clientHeight } = message.current
      if (clientHeight > 0 && scrollHeight - scrollTop - clientHeight <= END_SLACK_PX) setRead(true)
    }
    const waitLonger = (event: Event) => {
      if (stillPlace.current === null && isPress(event)) since = performance.now()
    }
    frame = requestAnimationFrame(watch)
    window.addEventListener("pointerdown", waitLonger, true)
    window.addEventListener("keydown", waitLonger, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("pointerdown", waitLonger, true)
      window.removeEventListener("keydown", waitLonger, true)
    }
  }, [])

  const accepts = (event: MouseEvent) =>
    event.detail <= 1 && button.current !== null && placeOf(button.current) === stillPlace.current
  return { button, message, ready: still && read, read, accepts }
}

const ignoreHeldKey = (event: KeyboardEvent) => {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault()
}

export function ReplyConfirmation({
  uiKey,
  threadId,
  reply,
}: {
  uiKey: string
  threadId: string
  reply: ProposedReply
}) {
  const { button, message, ready, read, accepts } = useSendGuard()
  const hold = use(HoldTranscript)
  useEffect(() => hold(), [hold])
  const [error, submit, isPending] = useActionState(async () => {
    try {
      await callPromise("threads.steer", { threadId, text: reply.text })
      dismissReply(uiKey, reply.id)
      return null
    } catch (cause) {
      return errorMessage(cause)
    }
  }, null)
  return (
    <section
      ref={(element) => {
        if (element !== null && takeUnseenReply(uiKey)) void revealOnceMeasured(element)
      }}
      aria-label={m.message_ui_reply_title()}
      className="flex flex-col gap-2 rounded-b-lg border-t border-border bg-muted p-3"
    >
      <p className="text-xs font-medium text-muted-foreground">{m.message_ui_reply_title()}</p>
      <p
        ref={message}
        dir="auto"
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a long message needs focus to scroll from the keyboard.
        tabIndex={0}
        className="max-h-40 scrollbar-gutter-stable overflow-y-auto rounded-sm text-sm wrap-anywhere whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {reply.text}
      </p>
      {error !== null && (
        <p role="alert" className="line-clamp-3 text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className={cn("min-w-0 flex-1 text-xs text-muted-foreground", read && "invisible")}>
          {m.message_ui_reply_read()}
        </p>
        <Button variant="ghost" size="sm" disabled={isPending} onClick={() => dismissReply(uiKey, reply.id)}>
          {m.common_cancel()}
        </Button>
        <Button
          ref={button}
          size="sm"
          disabled={!ready || isPending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onKeyDown={ignoreHeldKey}
          onClick={(event) => {
            if (accepts(event)) startTransition(submit)
          }}
        >
          {m.message_ui_reply_send()}
        </Button>
      </div>
    </section>
  )
}
