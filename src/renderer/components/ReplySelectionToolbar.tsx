import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { RiDoubleQuotesL } from "react-icons/ri"
import { placeSelectionToolbar, readReplySelection, type ReplySelection } from "../lib/replyQuote.ts"
import { m } from "../paraglide/messages.js"
import { Button } from "./ui/button.tsx"

const SETTLE_DELAY_MS = 150
const INTERACTIVE_SELECTOR =
  'input, textarea, select, button, a[href], [contenteditable], [role="textbox"], [role="combobox"]'

export function ReplySelectionToolbar({
  viewportRef,
  onQuote,
}: {
  readonly viewportRef: RefObject<HTMLElement | null>
  readonly onQuote: (text: string) => void
}) {
  const [selection, setSelection] = useState<ReplySelection | null>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const draggingRef = useRef(false)

  const commitQuote = (current: ReplySelection) => {
    onQuote(current.text)
    window.getSelection()?.removeAllRanges()
    setSelection(null)
  }

  const quoteSelection = useEffectEvent(commitQuote)

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!selection || event.defaultPrevented || event.isComposing) return
    if (event.key === "Escape") {
      event.preventDefault()
      setSelection(null)
      return
    }
    const active = document.activeElement
    const inToolbar = active !== null && toolbarRef.current?.contains(active) === true
    const inInteractive = active instanceof Element && active.closest(INTERACTIVE_SELECTOR) !== null
    if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey && !inToolbar && !inInteractive) {
      event.preventDefault()
      buttonRef.current?.focus()
      return
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !inInteractive
    ) {
      event.preventDefault()
      quoteSelection(selection)
    }
  })

  useEffect(() => {
    let rafId: number | null = null
    let settleId: number | null = null
    let watchingViewport = false

    const cancelPending = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      if (settleId !== null) {
        window.clearTimeout(settleId)
        settleId = null
      }
    }

    const onViewportMove = () => {
      const current = window.getSelection()
      if ((!current || current.isCollapsed) && toolbarRef.current === null) {
        stopWatchingViewport()
        return
      }
      cancelPending()
      setSelection(null)
      settleId = window.setTimeout(() => {
        settleId = null
        scheduleSync()
      }, SETTLE_DELAY_MS)
    }

    const startWatchingViewport = () => {
      if (watchingViewport) return
      watchingViewport = true
      document.addEventListener("scroll", onViewportMove, true)
      window.addEventListener("resize", onViewportMove)
    }

    const stopWatchingViewport = () => {
      if (!watchingViewport) return
      watchingViewport = false
      document.removeEventListener("scroll", onViewportMove, true)
      window.removeEventListener("resize", onViewportMove)
    }

    const syncSelection = () => {
      const viewport = viewportRef.current
      if (!viewport || draggingRef.current) {
        setSelection(null)
        return
      }
      const current = window.getSelection()
      const next = readReplySelection(current, viewport)
      setSelection(next)
      if (next !== null || (current !== null && !current.isCollapsed)) startWatchingViewport()
      else stopWatchingViewport()
    }

    const scheduleSync = () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        rafId = null
        syncSelection()
      })
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && toolbarRef.current?.contains(event.target)) return
      draggingRef.current = true
      cancelPending()
      setSelection(null)
    }

    const onPointerEnd = () => {
      if (!draggingRef.current) return
      draggingRef.current = false
      const current = window.getSelection()
      if (current !== null && !current.isCollapsed) startWatchingViewport()
      scheduleSync()
    }

    const onSelectionChange = () => {
      const current = window.getSelection()
      if (current !== null && !current.isCollapsed) startWatchingViewport()
      else if (toolbarRef.current === null) stopWatchingViewport()
      if (draggingRef.current) return
      scheduleSync()
    }

    const onDismiss = () => {
      draggingRef.current = false
      cancelPending()
      stopWatchingViewport()
      setSelection(null)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      handleKeyDown(event)
    }

    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("pointerup", onPointerEnd)
    document.addEventListener("mouseup", onPointerEnd)
    document.addEventListener("pointercancel", onPointerEnd)
    document.addEventListener("selectionchange", onSelectionChange)
    document.addEventListener("contextmenu", onDismiss)
    document.addEventListener("keydown", onKeyDown)
    window.addEventListener("blur", onDismiss)

    return () => {
      cancelPending()
      stopWatchingViewport()
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("pointerup", onPointerEnd)
      document.removeEventListener("mouseup", onPointerEnd)
      document.removeEventListener("pointercancel", onPointerEnd)
      document.removeEventListener("selectionchange", onSelectionChange)
      document.removeEventListener("contextmenu", onDismiss)
      document.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("blur", onDismiss)
    }
  }, [viewportRef])

  useLayoutEffect(() => {
    const toolbar = toolbarRef.current
    if (!selection || !toolbar) return
    const position = placeSelectionToolbar(
      selection,
      { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    )
    toolbar.style.left = `${position.left}px`
    toolbar.style.top = `${position.top}px`
    toolbar.dataset.placement = position.placement
  }, [selection])

  if (!selection) return null

  const quote = () => commitQuote(selection)

  return createPortal(
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={m.message_selection_toolbar()}
      className="fixed z-50 flex items-center gap-0.5 rounded-lg border border-border bg-popover p-0.5 shadow-md transition-[opacity,scale] duration-150 ease-out data-[placement=above]:origin-bottom data-[placement=below]:origin-top starting:opacity-0 motion-safe:starting:scale-96"
    >
      <Button
        ref={buttonRef}
        type="button"
        variant="ghost"
        size="xs"
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        action={quote}
      >
        <RiDoubleQuotesL aria-hidden />
        {m.message_quote()}
      </Button>
    </div>,
    document.body,
  )
}
