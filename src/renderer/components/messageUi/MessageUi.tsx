import type { UiElement } from "@hinacode/message-ui"
import { type ReactNode, useEffect } from "react"
import { dispatchMessageUi, type MessageUiScopeValue, updateMessageUi, useMessageUi } from "../../lib/messageUi.ts"
import { m } from "../../paraglide/messages.js"
import { ReplyConfirmation } from "./ReplyConfirmation.tsx"
import { FindPatternContext } from "../FindHighlight.tsx"
import { UiActionsContext, UiElements } from "./UiElements.tsx"

const withoutInnerCard = (elements: ReadonlyArray<UiElement>): ReadonlyArray<UiElement> => {
  const [only, ...rest] = elements
  return only?.type === "box" && rest.length === 0 ? [{ ...only, props: { ...only.props, surface: false } }] : elements
}

const FRAME = "not-prose my-[0.75em] min-w-0 rounded-lg border border-border"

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

  const empty = view.elements.length === 0
  if (empty && error === null && reply === null) {
    if (complete && finished)
      return acked === 0 ? <FindPatternContext value={null}>{fallback}</FindPatternContext> : null
    return (
      <output data-message-ui-pending className={`${FRAME} block p-4 text-sm text-muted-foreground`}>
        {complete ? m.message_ui_loading() : m.message_ui_building()}
      </output>
    )
  }
  const broken = error !== null && empty && reply === null
  return (
    <>
      {!broken && (
        <section aria-label={m.message_ui_label()} data-message-ui className={FRAME}>
          <p className="border-b border-border px-4 py-1.5 text-xs text-muted-foreground">
            {m.message_ui_made_by_agent()}
          </p>
          {!empty && (
            <div className="isolate flex min-w-0 flex-col gap-3 p-4">
              <UiActionsContext
                value={{ acked, send: (id, event, payload) => dispatchMessageUi(key, id, event, payload) }}
              >
                <UiElements elements={withoutInnerCard(view.elements)} />
              </UiActionsContext>
            </div>
          )}
          {reply !== null && <ReplyConfirmation key={reply.id} uiKey={key} threadId={scope.threadId} reply={reply} />}
        </section>
      )}
      {error !== null && (
        <p role="alert" className="not-prose my-2 line-clamp-3 text-xs wrap-anywhere text-muted-foreground">
          {broken ? m.message_ui_failed({ message: error }) : m.message_ui_stopped({ message: error })}
        </p>
      )}
      {broken && <FindPatternContext value={null}>{fallback}</FindPatternContext>}
    </>
  )
}
