import type { UiElement } from "@hinacode/message-ui"
import { type ReactNode, useActionState, useEffect } from "react"
import { errorMessage } from "../../lib/errorMessage.ts"
import {
  dismissReply,
  dispatchMessageUi,
  type MessageUiScopeValue,
  takeUnseenReply,
  updateMessageUi,
  useMessageUi,
} from "../../lib/messageUi.ts"
import { callPromise } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { UiActionsContext, UiElements } from "./UiElements.tsx"

const withoutInnerCard = (elements: ReadonlyArray<UiElement>): ReadonlyArray<UiElement> => {
  const [only, ...rest] = elements
  return only?.type === "box" && rest.length === 0 ? [{ ...only, props: { ...only.props, surface: false } }] : elements
}

const FRAME = "not-prose my-[0.75em] min-w-0 rounded-lg border border-border p-4"

export function MessageUi({
  source,
  offset,
  complete,
  scope,
  fallback,
}: {
  source: string
  offset: number
  complete: boolean
  scope: MessageUiScopeValue
  fallback: ReactNode
}) {
  const key = `${scope.part}:${offset}`
  const { view, error, acked, reply, finished } = useMessageUi(key)
  useEffect(() => updateMessageUi(key, source, complete), [key, source, complete])

  if (view.elements.length === 0 && error === null) {
    if (complete && finished) return acked === 0 ? fallback : null
    return (
      <output data-message-ui-pending className={`${FRAME} block text-sm text-muted-foreground`}>
        {complete ? m.message_ui_loading() : m.message_ui_building()}
      </output>
    )
  }
  const broken = error !== null && view.elements.length === 0
  return (
    <>
      {!broken && (
        <section aria-label={m.message_ui_label()} data-message-ui className={`${FRAME} flex flex-col gap-3`}>
          <UiActionsContext value={{ acked, send: (id, event, payload) => dispatchMessageUi(key, id, event, payload) }}>
            <UiElements elements={withoutInnerCard(view.elements)} />
          </UiActionsContext>
          {reply !== null && <ReplyConfirmation key={reply} uiKey={key} threadId={scope.threadId} text={reply} />}
        </section>
      )}
      {error !== null && (
        <p role="alert" className="not-prose my-2 line-clamp-3 text-xs wrap-anywhere text-muted-foreground">
          {broken ? m.message_ui_failed({ message: error }) : m.message_ui_stopped({ message: error })}
        </p>
      )}
      {broken && fallback}
    </>
  )
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))

const revealOnceMeasured = async (element: HTMLElement) => {
  await nextFrame()
  await nextFrame()
  element.scrollIntoView({ block: "center" })
}

function ReplyConfirmation({ uiKey, threadId, text }: { uiKey: string; threadId: string; text: string }) {
  const [error, submit, isPending] = useActionState(async () => {
    try {
      await callPromise("threads.steer", { threadId, text })
      dismissReply(uiKey)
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
      className="flex flex-col gap-2 rounded-lg bg-muted p-3"
    >
      <p className="text-xs font-medium text-muted-foreground">{m.message_ui_reply_title()}</p>
      <p className="max-h-40 scrollbar-gutter-stable overflow-y-auto text-sm wrap-anywhere whitespace-pre-wrap">
        {text}
      </p>
      {error !== null && (
        <p role="alert" className="line-clamp-3 text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={isPending} onClick={() => dismissReply(uiKey)}>
          {m.common_cancel()}
        </Button>
        <Button size="sm" disabled={isPending} action={submit}>
          {m.message_ui_reply_send()}
        </Button>
      </div>
    </section>
  )
}
