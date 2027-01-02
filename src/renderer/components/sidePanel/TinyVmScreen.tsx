import RFB from "@novnc/novnc"
import { matchesKeyboardEvent } from "@tanstack/react-hotkeys"
import { cn } from "cn"
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react"
import type { VmControl } from "../../../shared/domain.ts"
import { isEditableTarget } from "../../lib/editableTarget.ts"
import { toastError } from "../../lib/errorMessage.ts"
import { VncChannel } from "../../lib/vncChannel.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { HAND_BACK_CHORD, Spinner, type VmDrop, VmDropOverlay, vmScreenId } from "./TinyVmView.tsx"
import { attachTextInput, isComposing, type PasteChord, pasteIntoVm } from "./vmTextInput.ts"
import { FullscreenExitIcon } from "@hinacode/icons"

type Connection = "connecting" | "connected" | "lost"

interface Point {
  readonly x: number
  readonly y: number
}

interface Composition extends Point {
  readonly text: string
}

const CARET_HEIGHT = 24

// FIXME: Electron's Edit menu binds Paste and Match Style to Command+Option+Shift+V, so Command+Shift+V fires no paste event
const matchesPaste = (key: globalThis.KeyboardEvent) =>
  matchesKeyboardEvent(key, "Mod+V") || (!key.metaKey && matchesKeyboardEvent(key, "Mod+Shift+V"))

interface TinyVmScreenProps {
  readonly threadId: string
  readonly control: VmControl
  readonly bare?: boolean
  readonly screenId?: string
  readonly fullscreenControls?: ReactNode
  readonly onHandBack: () => void
  readonly onReconnect: () => void
  readonly drop: VmDrop
}

export default function TinyVmScreen({
  threadId,
  control,
  bare = false,
  screenId,
  fullscreenControls,
  onHandBack,
  onReconnect,
  drop,
}: TinyVmScreenProps) {
  const id = screenId ?? vmScreenId(threadId)
  const targetRef = useRef<HTMLDivElement>(null)
  const rfbRef = useRef<RFB | null>(null)
  const controlRef = useRef(control)
  const caretRef = useRef<Point>({ x: 8, y: 8 })
  const pasteChordRef = useRef<PasteChord | undefined>(undefined)
  const heldKeysRef = useRef(new Set<string>())
  const [composition, setComposition] = useState<Composition | null>(null)
  const [connection, setConnection] = useState<Connection>("connecting")
  const [fullscreen, setFullscreen] = useState(false)

  const applyControl = useEffectEvent((rfb: RFB) => {
    rfb.viewOnly = control !== "user"
    rfb.focusOnClick = control === "user"
  })

  useEffect(() => {
    const target = targetRef.current
    if (!target) return
    const rfb = new RFB(target, new VncChannel(threadId), { shared: true })
    rfb.scaleViewport = true
    rfb.resizeSession = false
    rfb.background = "var(--muted)"
    applyControl(rfb)
    const onConnect = () => setConnection("connected")
    const onDisconnect = () => setConnection("lost")
    const onClipboard = (event: Event) => {
      if (!document.hasFocus() || !target.contains(document.activeElement)) return
      const text: unknown = event instanceof CustomEvent ? Reflect.get(Object(event.detail), "text") : undefined
      if (typeof text === "string" && text !== "") navigator.clipboard.writeText(text).catch(toastError)
    }
    const onPaste = (event: ClipboardEvent) => {
      if (!target.contains(document.activeElement)) return
      event.preventDefault()
      const chord = pasteChordRef.current
      pasteChordRef.current = undefined
      pasteIntoVm(rfb, event.clipboardData?.getData("text/plain") ?? "", chord, heldKeysRef.current)
    }
    const canvas = target.querySelector("canvas")
    const detachTextInput =
      canvas &&
      attachTextInput(canvas, rfb, {
        compose: (text) => setComposition(text === "" ? null : { text, ...caretRef.current }),
        caret: () => {
          const bounds = target.getBoundingClientRect()
          const caret = caretRef.current
          return new DOMRect(bounds.left + caret.x, bounds.top + caret.y, 1, CARET_HEIGHT)
        },
      })
    rfb.addEventListener("connect", onConnect)
    rfb.addEventListener("disconnect", onDisconnect)
    rfb.addEventListener("clipboard", onClipboard)
    document.addEventListener("paste", onPaste)
    rfbRef.current = rfb
    return () => {
      detachTextInput?.()
      document.removeEventListener("paste", onPaste)
      rfb.removeEventListener("connect", onConnect)
      rfb.removeEventListener("disconnect", onDisconnect)
      rfb.removeEventListener("clipboard", onClipboard)
      rfb.disconnect()
      rfbRef.current = null
    }
  }, [threadId])

  useEffect(() => {
    const rfb = rfbRef.current
    if (rfb) applyControl(rfb)
    const typingElsewhere = isEditableTarget(document.activeElement)
    if (control === "user" && controlRef.current !== "user" && !typingElsewhere) rfb?.focus()
    controlRef.current = control
  }, [control])

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement?.id === id)
    document.addEventListener("fullscreenchange", onChange)
    return () => document.removeEventListener("fullscreenchange", onChange)
  }, [id])

  // FIXME: noVNC takes every key while the user has control, Tab included
  const onKeyDownCapture = (event: KeyboardEvent<HTMLElement>) => {
    if (control !== "user") return
    const key = event.nativeEvent
    heldKeysRef.current.add(key.code)
    if (isComposing(key)) {
      event.stopPropagation()
    } else if (matchesKeyboardEvent(key, HAND_BACK_CHORD)) {
      event.preventDefault()
      event.stopPropagation()
      onHandBack()
    } else if (matchesPaste(key)) {
      pasteChordRef.current = { shift: key.shiftKey, meta: key.metaKey }
      event.stopPropagation()
    }
  }

  const onKeyUpCapture = (event: KeyboardEvent<HTMLElement>) => {
    heldKeysRef.current.delete(event.nativeEvent.code)
  }

  const onPointerDownCapture = (event: PointerEvent<HTMLElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    caretRef.current = { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the section holds the noVNC canvas the user drives with mouse and keyboard; dropping files on it copies them into the VM.
    <section
      id={id}
      aria-label={m.vm_screen()}
      onKeyDownCapture={onKeyDownCapture}
      onKeyUpCapture={onKeyUpCapture}
      onBlurCapture={() => heldKeysRef.current.clear()}
      onPointerDownCapture={onPointerDownCapture}
      {...drop.dropTarget}
      className={cn(
        "relative aspect-16/10 w-full overflow-hidden bg-muted [&:fullscreen]:rounded-none",
        !bare && "rounded-md",
        !bare && control === "user" && "outline-2 outline-offset-2 outline-working",
      )}
    >
      <div ref={targetRef} className={cn("absolute inset-0", control !== "user" && "[&_canvas]:cursor-default!")} />
      {control === "user" && composition && (
        <span
          className="pointer-events-none absolute z-10 rounded-sm bg-popover px-1 text-sm leading-6 wrap-anywhere whitespace-pre-wrap text-popover-foreground underline shadow-md"
          style={{ left: composition.x, top: composition.y, maxWidth: `calc(100% - ${composition.x}px)` }}
        >
          {composition.text}
        </span>
      )}
      {fullscreen && (
        <div className="absolute top-3 right-3 flex items-center gap-2 rounded-[12px] bg-background/90 p-1 shadow-md">
          {fullscreenControls}
          <Button variant="ghost" size="xs" action={() => document.exitFullscreen().catch(toastError)}>
            <FullscreenExitIcon aria-hidden />
            {m.vm_exit_fullscreen()}
          </Button>
        </div>
      )}
      <VmDropOverlay drop={drop} />
      {connection === "connecting" && (
        <div className="absolute inset-0 flex items-center justify-center bg-muted">
          <Spinner label={m.vm_connecting()} />
        </div>
      )}
      {connection === "lost" && (
        <div
          role="alert"
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-muted p-6 text-center"
        >
          <p className="text-sm">{m.vm_disconnected()}</p>
          <Button variant="outline" size="sm" onClick={onReconnect}>
            {m.vm_reconnect()}
          </Button>
        </div>
      )}
    </section>
  )
}
