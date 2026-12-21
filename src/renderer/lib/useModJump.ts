import { useEffect, useState } from "react"

const HOLD_DELAY_MS = 220

export function useModJumpActive(): boolean {
  const [active, setActive] = useState(false)

  useEffect(() => {
    let timer: number | null = null

    const clear = () => {
      if (timer !== null) {
        window.clearTimeout(timer)
        timer = null
      }
      setActive(false)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return
      const isMod = event.key === "Meta" || event.key === "Control"
      if (!isMod) {
        clear()
        return
      }
      if (event.shiftKey || event.altKey) {
        clear()
        return
      }
      if (timer !== null) return
      timer = window.setTimeout(() => {
        timer = null
        setActive(true)
      }, HOLD_DELAY_MS)
    }

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Meta" || event.key === "Control") clear()
    }

    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("keyup", onKeyUp)
    window.addEventListener("blur", clear)
    window.addEventListener("mousedown", clear)
    return () => {
      clear()
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("keyup", onKeyUp)
      window.removeEventListener("blur", clear)
      window.removeEventListener("mousedown", clear)
    }
  }, [])

  return active
}
