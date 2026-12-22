import { useEffect, useEffectEvent, useState } from "react"
import { ownParts } from "../../shared/activityFold.ts"
import type { Message } from "../../shared/domain.ts"

const AWAY_MIN_MS = 10_000

interface Departure {
  readonly messageId: string
  readonly parts: number
  readonly at: number
}

export interface LeftOff {
  readonly messageId: string
  readonly partIndex: number
  readonly at: number
}

const departures = new Map<string, Departure>()

export function firstNewPart(messages: ReadonlyArray<Message>, departure: Departure): LeftOff | null {
  const { at } = departure
  const position = messages.findIndex((message) => message.id === departure.messageId)
  const message = messages[position]
  if (message === undefined) return null
  const added = ownParts(message)[departure.parts]
  if (added !== undefined) return { messageId: message.id, partIndex: added.index, at }
  const next = messages[position + 1]
  return next === undefined ? null : { messageId: next.id, partIndex: 0, at }
}

const returnTo = (threadId: string | undefined, messages: ReadonlyArray<Message>) => {
  const departure = threadId === undefined ? undefined : departures.get(threadId)
  if (departure === undefined || Date.now() - departure.at < AWAY_MIN_MS) return null
  return firstNewPart(messages, departure)
}

export function useLeftOff(threadId: string | undefined, messages: ReadonlyArray<Message>) {
  const [leftOff, setLeftOff] = useState(() => returnTo(threadId, messages))
  const leave = useEffectEvent(() => {
    const last = messages.at(-1)
    if (threadId === undefined || last === undefined) return
    departures.set(threadId, { messageId: last.id, parts: ownParts(last).length, at: Date.now() })
  })
  const comeBack = useEffectEvent(() => setLeftOff((current) => returnTo(threadId, messages) ?? current))

  useEffect(() => {
    const onBlur = () => {
      if (!document.hasFocus()) leave()
    }
    const onFocus = () => comeBack()
    window.addEventListener("blur", onBlur)
    window.addEventListener("focus", onFocus)
    return () => {
      window.removeEventListener("blur", onBlur)
      window.removeEventListener("focus", onFocus)
      if (document.hasFocus()) leave()
    }
  }, [])

  return leftOff
}
