import { type RefObject, useEffect, useEffectEvent, useReducer, useRef } from "react"
import { Keyboard, Platform } from "react-native"
import type { ComposerInputHandle } from "@/components/composer-input.types"
import { composerFocus, restingFocus } from "@/lib/composer-focus"

const KEYBOARD_WAIT_MS = 150
const opensWithKeyboard = Platform.OS === "android"

export function useComposerFocus(input: RefObject<ComposerInputHandle | null>) {
  const [{ focused, covered, open, used }, send] = useReducer(composerFocus, restingFocus)
  const wait = useRef<ReturnType<typeof setTimeout>>(undefined)

  const settleLater = () => {
    clearTimeout(wait.current)
    wait.current = setTimeout(() => send("settled"), KEYBOARD_WAIT_MS)
  }

  const keyboardHidden = useEffectEvent(() => {
    clearTimeout(wait.current)
    send("keyboardHidden")
    if (!covered) input.current?.blur()
  })

  useEffect(() => {
    if (!opensWithKeyboard) return
    const subscriptions = [
      Keyboard.addListener("keyboardDidShow", () => send("keyboardShown")),
      Keyboard.addListener("keyboardDidHide", () => keyboardHidden()),
    ]
    return () => subscriptions.forEach((subscription) => subscription.remove())
  }, [])

  const refocus = () => {
    send("reopen")
    input.current?.focus()
    settleLater()
  }

  return {
    focused,
    open,
    used,
    onFocus: () => {
      send("focus")
      if (opensWithKeyboard) settleLater()
      else send("settled")
    },
    onBlur: () => send("blur"),
    refocusWithin: () => {
      send("focus")
      send("settled")
    },
    refocus,
    cover: () => send("covered"),
    uncover: () => {
      send("uncovered")
      if (open) refocus()
    },
  }
}
