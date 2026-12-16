import { CloseIcon, MicIcon, StopIcon } from "@hinacode/icons"
import { useEffect, useRef } from "react"
import { useKeymap } from "../keybindings/useKeybindings.ts"
import { useSecondsNow } from "../lib/useNow.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { cancelDictation, type Dictation, finishDictation } from "../stores/dictation.ts"
import { ChordKeys } from "./ChordKeys.tsx"
import { ghostButton } from "./assistant-ui/elements/surfaces"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"

const LEVEL_BARS = Array.from({ length: 24 }, (_, index) => index)
const LEVEL_INTERVAL_MS = 60

export function DictateButton({ dictation, onStart }: { dictation: Dictation | null; onStart: () => void }) {
  const chord = useKeymap()["composer.dictate"]
  const recording = dictation?.phase === "recording"
  const label = recording ? m.dictation_stop() : m.dictation_start()
  const Icon = recording ? StopIcon : MicIcon
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            disabled={dictation !== null && !recording}
            onClick={recording ? () => void finishDictation() : onStart}
            className={cn(
              ghostButton,
              "size-8 shrink-0 disabled:pointer-events-none disabled:opacity-30",
              recording && "text-destructive hover:text-destructive",
            )}
          >
            <Icon aria-hidden className="size-4" />
          </button>
        }
      />
      <TooltipContent>
        {label}
        {chord && <ChordKeys chord={chord} />}
      </TooltipContent>
    </Tooltip>
  )
}

export function DictationStatus({ dictation }: { dictation: Dictation }) {
  useEffect(() => {
    const discardOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      cancelDictation()
    }
    window.addEventListener("keydown", discardOnEscape, { capture: true })
    return () => window.removeEventListener("keydown", discardOnEscape, { capture: true })
  }, [])

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
      <output className={cn("truncate tabular-nums", dictation.phase === "recording" && "sr-only")}>
        {statusText(dictation)}
      </output>
      {dictation.phase === "recording" && (
        <>
          <Level read={dictation.level} />
          <Elapsed since={dictation.startedAt} />
        </>
      )}
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={m.dictation_discard()}
              onClick={cancelDictation}
              className={cn(ghostButton, "size-6 shrink-0")}
            >
              <CloseIcon aria-hidden className="size-3.5" />
            </button>
          }
        />
        <TooltipContent>
          {m.dictation_discard()}
          <ChordKeys chord="Escape" />
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

const statusText = (dictation: Dictation) => {
  if (dictation.phase === "recording") return m.dictation_recording()
  if (dictation.phase === "transcribing") return m.dictation_transcribing()
  return dictation.downloadPercent === null
    ? m.dictation_starting()
    : m.dictation_downloading({ percent: dictation.downloadPercent })
}

function Elapsed({ since }: { since: number }) {
  const seconds = Math.max(0, Math.floor((useSecondsNow() - since) / 1000))
  return (
    <span aria-hidden className="tabular-nums">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  )
}

function Level({ read }: { read: () => number }) {
  const barsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const levels = LEVEL_BARS.map(() => 0)
    const timer = setInterval(() => {
      levels.shift()
      levels.push(read())
      for (const [index, bar] of [...(barsRef.current?.children ?? [])].entries())
        (bar as HTMLElement).style.scale = `1 ${Math.max(0.12, levels[index] ?? 0)}`
    }, LEVEL_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [read])
  return (
    <div ref={barsRef} aria-hidden className="flex h-4 min-w-0 items-center gap-0.5 overflow-hidden">
      {LEVEL_BARS.map((bar) => (
        <span key={bar} className="h-full w-0.5 shrink-0 scale-y-12 rounded-full bg-foreground/70" />
      ))}
    </div>
  )
}
