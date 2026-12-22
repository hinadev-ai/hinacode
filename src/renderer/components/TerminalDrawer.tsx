import {
  type KeyboardEvent,
  type PointerEvent,
  startTransition,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import type { TerminalSession } from "../../shared/domain.ts"
import { terminalMention } from "../../shared/mentions.ts"
import { useKeymap } from "../keybindings/useKeybindings.ts"
import { TERMINAL_HEIGHT_BOUNDS } from "../lib/panelSize.ts"
import { scrollIntoViewNearest } from "../lib/scrollIntoViewNearest.ts"
import { terminalLabel } from "../lib/terminalLabel.ts"
import { attachTerminal, focusTerminal, showTerminal, terminalSelection } from "../lib/terminalScreens.ts"
import { m } from "../paraglide/messages.js"
import { useDrafts } from "../stores/drafts.ts"
import { useTerminals } from "../stores/terminals.ts"
import { useUi } from "../stores/ui.ts"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog.tsx"
import { ChordKeys } from "./ChordKeys.tsx"
import { Button } from "./ui/button.tsx"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "./ui/context-menu.tsx"
import { DropdownMenuItem } from "./ui/dropdown-menu.tsx"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"
import { AtIcon, ChatIcon, ChevronDownIcon, CloseIcon, CopyIcon, PlusIcon, TerminalIcon } from "@hinacode/icons"

const MIN_HEIGHT = TERMINAL_HEIGHT_BOUNDS.min
const KEYBOARD_STEP = 24

const terminals = () => useTerminals.getState()

const squeezedHeightOf = (form: HTMLElement) => {
  const bar = form.querySelector<HTMLElement>("[data-slot=composer-bar]")
  const toolbar = bar?.querySelector<HTMLElement>("[data-slot=composer-toolbar]")
  if (!bar || !toolbar) return 0
  const { paddingBottom, borderBottomWidth } = getComputedStyle(bar)
  const contentBottom =
    toolbar.getBoundingClientRect().bottom + Number.parseFloat(paddingBottom) + Number.parseFloat(borderBottomWidth)
  return Math.max(0, contentBottom - bar.getBoundingClientRect().bottom)
}

const composerRoomIn = (column: HTMLElement) => {
  const dock = column.querySelector<HTMLElement>("[data-composer-dock]")
  if (!dock) return 0
  const region = dock.parentElement!.clientHeight
  // oxlint-disable-next-line hinacode/no-comments
  // Nothing can be measured in a collapsed region, so fall back to the minimum height, which gives it room again
  if (region === 0) return Number.NEGATIVE_INFINITY
  const form = dock.querySelector<HTMLElement>("[data-composer-form]")
  const dockRoom = region - dock.offsetHeight
  if (!form) return dockRoom
  // oxlint-disable-next-line hinacode/no-comments
  // The form's max height is a share of the region (`max-h-[60cqh]`), so it shrinks before the dock fills the region
  const formShare = Number.parseFloat(getComputedStyle(form).maxHeight) / region
  if (!Number.isFinite(formShare) || formShare <= 0) return dockRoom
  const formHeight = form.getBoundingClientRect().height + squeezedHeightOf(form)
  return Math.min(dockRoom, region - formHeight / formShare)
}

const maxHeightOf = (drawer: HTMLElement) =>
  Math.max(MIN_HEIGHT, Math.round(drawer.offsetHeight + composerRoomIn(drawer.parentElement!)))

export function TerminalToggle({ threadId }: { threadId: string }) {
  const open = useTerminals((state) => state.byThreadId[threadId]?.open ?? false)
  const chord = useKeymap()["terminal.toggle"]
  const label = open ? m.terminal_hide() : m.terminal_show()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            aria-expanded={open}
            action={() => useTerminals.getState().toggle(threadId)}
          />
        }
      >
        <TerminalIcon aria-hidden />
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        {chord && <ChordKeys chord={chord} />}
      </TooltipContent>
    </Tooltip>
  )
}

export function TerminalDrawer({ threadId }: { threadId: string }) {
  const thread = useTerminals((state) => state.byThreadId[threadId])
  if (!thread?.open) return null
  return <OpenDrawer key={threadId} threadId={threadId} sessions={thread.sessions} activeId={thread.activeId} />
}

interface OpenDrawerProps {
  readonly threadId: string
  readonly sessions: ReadonlyArray<TerminalSession>
  readonly activeId: string | null
}

function OpenDrawer({ threadId, sessions, activeId }: OpenDrawerProps) {
  const savedHeight = useTerminals((state) => state.height)
  const error = useTerminals((state) => state.error)
  const sectionRef = useRef<HTMLElement>(null)
  const [maxHeight, setMaxHeight] = useState<number>()
  const height = Math.min(savedHeight, maxHeight ?? savedHeight)
  const [confirmClose, setConfirmClose] = useState<{ session: TerminalSession; name: string } | null>(null)

  useEffect(() => {
    const section = sectionRef.current!
    const focusShell = (event: globalThis.MouseEvent) => {
      if (activeId && !(event.target as Element).closest("button, [role=separator], .wterm")) focusTerminal(activeId)
    }
    section.addEventListener("click", focusShell)
    return () => section.removeEventListener("click", focusShell)
  }, [activeId])

  useEffect(() => {
    const drawer = sectionRef.current!
    const column = drawer.parentElement!
    const observer = new ResizeObserver(() => setMaxHeight(maxHeightOf(drawer)))
    observer.observe(drawer)
    observer.observe(column)
    for (const part of column.querySelectorAll("[data-composer-dock], [data-slot=composer-bar]")) observer.observe(part)
    return () => observer.disconnect()
  }, [])

  const hide = () => {
    const hidden = terminals().toggle(threadId)
    useUi.getState().requestComposerFocus()
    return hidden
  }

  return (
    <section
      ref={sectionRef}
      aria-label={m.terminal_label()}
      className="relative flex shrink-0 flex-col overflow-hidden border-t border-border bg-background"
      style={{ height }}
    >
      <ResizeHandle height={height} maxHeight={maxHeight} />
      <Tabs
        value={activeId}
        onValueChange={(id: string) => terminals().setActive(threadId, id)}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="flex h-8 shrink-0 items-center gap-1 px-2">
          <TabsList
            variant="line"
            aria-label={m.terminal_sessions()}
            className="min-w-0 scrollbar-none overflow-x-auto overflow-y-hidden"
          >
            {sessions.map((session, index) => (
              <SessionTab
                key={session.id}
                session={session}
                name={terminalLabel(session, index)}
                active={session.id === activeId}
                onClose={() => {
                  const name = terminalLabel(session, index)
                  if (session.command === null) void terminals().close(threadId, session.id)
                  else startTransition(() => setConfirmClose({ session, name }))
                }}
              />
            ))}
          </TabsList>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.terminal_new()}
            title={m.terminal_new()}
            action={() => terminals().openSession(threadId)}
          >
            <PlusIcon aria-hidden />
          </Button>
          <div className="flex-1" />
          <Button variant="ghost" size="icon-xs" aria-label={m.terminal_hide()} title={m.terminal_hide()} action={hide}>
            <ChevronDownIcon aria-hidden />
          </Button>
        </div>
        {error && (
          <p role="alert" className="px-3 py-2 text-xs text-destructive">
            {m.terminal_failed({ message: error })}
          </p>
        )}
        {sessions.map((session) => (
          <TabsContent key={session.id} value={session.id} keepMounted className="min-h-0 data-hidden:hidden">
            <TerminalScreen threadId={threadId} id={session.id} active={session.id === activeId} />
          </TabsContent>
        ))}
      </Tabs>
      <CloseRunningDialog
        target={confirmClose}
        onCancel={() => startTransition(() => setConfirmClose(null))}
        onClose={(session) => {
          startTransition(() => setConfirmClose(null))
          void terminals().close(threadId, session.id)
        }}
      />
    </section>
  )
}

interface CloseRunningDialogProps {
  readonly target: { readonly session: TerminalSession; readonly name: string } | null
  readonly onCancel: () => void
  readonly onClose: (session: TerminalSession) => void
}

function CloseRunningDialog({ target, onCancel, onClose }: CloseRunningDialogProps) {
  const command = target?.session.command
  return (
    <AlertDialog open={target !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.terminal_close_running_title({ name: target?.name ?? "" })}</AlertDialogTitle>
          <AlertDialogDescription>
            {command ? m.terminal_close_running_body({ command }) : m.terminal_close_running_body_unknown()}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => target && onClose(target.session)}>
            {m.terminal_close_running_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

interface SessionTabProps {
  readonly session: TerminalSession
  readonly name: string
  readonly active: boolean
  readonly onClose: () => void
}

function SessionTab({ session, name, active, onClose }: SessionTabProps) {
  const exited = session.status === "exited"
  return (
    <div ref={active ? scrollIntoViewNearest : undefined} className="group/session flex items-center">
      <TabsTrigger value={session.id} className="h-6 flex-none gap-1.5 px-2 text-xs">
        {name}
        {session.command && (
          <span className="max-w-40 truncate font-mono text-muted-foreground" title={session.command}>
            {session.command}
          </span>
        )}
        {exited && <span className="text-muted-foreground">{m.terminal_tab_exited()}</span>}
      </TabsTrigger>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={m.terminal_close({ name })}
        title={m.terminal_close({ name })}
        onClick={onClose}
      >
        <CloseIcon aria-hidden />
      </Button>
    </div>
  )
}

const fencedText = (text: string) => {
  const longestRun = Math.max(2, ...Array.from(text.matchAll(/`+/g), (run) => run[0].length))
  const fence = "`".repeat(longestRun + 1)
  return `${fence}text\n${text.replace(/\n+$/, "")}\n${fence}`
}

function TerminalScreen({ threadId, id, active }: { threadId: string; id: string; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState<string | null>(null)
  const focusAfterClose = useRef<"terminal" | "composer">("terminal")

  useLayoutEffect(() => attachTerminal(id, ref.current!), [id])

  useEffect(() => {
    showTerminal(id, active)
    if (active) focusTerminal(id)
  }, [id, active])

  const toComposer = (append: (drafts: ReturnType<typeof useDrafts.getState>) => void) => {
    append(useDrafts.getState())
    focusAfterClose.current = "composer"
  }

  const restoreFocus = () => {
    if (focusAfterClose.current === "composer") useUi.getState().requestComposerFocus()
    else focusTerminal(id)
    focusAfterClose.current = "terminal"
  }

  return (
    <ContextMenu
      onOpenChange={(open) => open && setSelection(terminalSelection(id))}
      onOpenChangeComplete={(open) => !open && restoreFocus()}
    >
      <ContextMenuTrigger
        render={
          <div
            ref={ref}
            className="h-full focus-within:outline-1 focus-within:-outline-offset-1 focus-within:outline-ring/50"
          />
        }
      />
      <ContextMenuContent finalFocus={false}>
        {selection !== null && (
          <>
            <DropdownMenuItem onClick={() => void navigator.clipboard.writeText(selection)}>
              <CopyIcon aria-hidden />
              {m.context_menu_copy()}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => toComposer((drafts) => drafts.appendBlock(threadId, fencedText(selection)))}
            >
              <ChatIcon aria-hidden />
              {m.terminal_send_selection()}
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem onClick={() => toComposer((drafts) => drafts.appendText(threadId, terminalMention(id)))}>
          <AtIcon aria-hidden />
          {m.terminal_mention()}
        </DropdownMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function ResizeHandle({ height, maxHeight }: { height: number; maxHeight: number | undefined }) {
  const setHeight = useTerminals((state) => state.setHeight)
  const ref = useRef<HTMLDivElement>(null)
  const stopDragRef = useRef<(() => void) | null>(null)

  useEffect(() => () => stopDragRef.current?.(), [])

  const resize = (next: number, persist = true, ceiling = maxHeightOf(ref.current!.parentElement!)) =>
    setHeight(Math.round(Math.min(ceiling, Math.max(MIN_HEIGHT, next))), persist)

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    stopDragRef.current?.()
    const startY = event.clientY
    const startHeight = height
    const ceiling = maxHeightOf(ref.current!.parentElement!)
    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    let latest: number | null = null
    let frame: number | null = null
    let active = true
    const flush = () => {
      frame = null
      if (active && latest !== null) resize(latest, false, ceiling)
    }
    const move = (moved: globalThis.PointerEvent) => {
      latest = startHeight + startY - moved.clientY
      if (frame === null) frame = requestAnimationFrame(flush)
    }
    const stop = () => {
      if (!active) return
      active = false
      stopDragRef.current = null
      if (frame !== null) cancelAnimationFrame(frame)
      if (latest !== null) resize(latest, true, ceiling)
      handle.removeEventListener("pointermove", move)
      handle.removeEventListener("pointerup", stop)
      handle.removeEventListener("pointercancel", stop)
      handle.removeEventListener("lostpointercapture", stop)
    }
    stopDragRef.current = stop
    handle.addEventListener("pointermove", move)
    handle.addEventListener("pointerup", stop)
    handle.addEventListener("pointercancel", stop)
    handle.addEventListener("lostpointercapture", stop)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowUp") resize(height + KEYBOARD_STEP)
    else if (event.key === "ArrowDown") resize(height - KEYBOARD_STEP)
    else return
    event.preventDefault()
  }

  return (
    <div
      ref={ref}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a focusable window splitter (WAI-ARIA), which jsx-a11y does not allow on <hr>
      role="separator"
      aria-orientation="horizontal"
      aria-label={m.terminal_resize()}
      aria-valuenow={height}
      aria-valuemin={MIN_HEIGHT}
      aria-valuemax={maxHeight}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      className="absolute inset-x-0 top-0 z-10 h-1.5 cursor-row-resize outline-none hover:bg-ring/20 focus-visible:bg-ring/50"
    />
  )
}
