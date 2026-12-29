import { ChevronLeftIcon, ChevronRightIcon } from "@hinacode/icons"
import { type KeyboardEvent, type ReactNode, use, useLayoutEffect, useRef } from "react"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { SlideShown } from "./MediaPlayer.tsx"

const nearestSlide = (viewport: HTMLElement) =>
  viewport.clientWidth === 0 ? 0 : Math.round(Math.abs(viewport.scrollLeft) / viewport.clientWidth)

export function Carousel({
  label,
  value,
  onChange,
  slides,
}: {
  label: string
  value: number
  onChange: (index: number) => void
  slides: ReadonlyArray<{ readonly key: string; readonly content: ReactNode }>
}) {
  const viewport = useRef<HTMLElement>(null)
  const settled = useRef(false)
  const visible = use(SlideShown)
  const last = Math.max(0, slides.length - 1)
  const index = Math.min(last, Math.max(0, Math.round(value)))

  useLayoutEffect(() => {
    const element = viewport.current
    if (element === null || slides.length === 0) return
    if (nearestSlide(element) !== index)
      element.scrollTo({ left: index * element.clientWidth, behavior: settled.current ? "auto" : "instant" })
    settled.current = true
  }, [index, slides.length])

  const go = (to: number) => {
    const next = Math.min(last, Math.max(0, to))
    if (next !== index) onChange(next)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return
    const to = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: last }[event.key]
    if (to === undefined) return
    event.preventDefault()
    go(to)
  }
  const place = m.message_ui_slide_position({ position: index + 1, total: slides.length })

  return (
    <section aria-roledescription={m.message_ui_carousel()} aria-label={label} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-1">
        <p className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">{label}</p>
        <output className="shrink-0 px-1 text-xs text-muted-foreground tabular-nums">{place}</output>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.message_ui_previous_slide()}
          disabled={index === 0}
          focusableWhenDisabled
          onClick={() => go(index - 1)}
        >
          <ChevronLeftIcon aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.message_ui_next_slide()}
          disabled={index === last}
          focusableWhenDisabled
          onClick={() => go(index + 1)}
        >
          <ChevronRightIcon aria-hidden />
        </Button>
      </div>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-static-element-interactions -- the scroller takes arrow keys while it has focus. */}
      <section
        ref={viewport}
        aria-label={m.message_ui_slides()}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroller needs focus to scroll from the keyboard.
        tabIndex={0}
        onKeyDown={onKeyDown}
        onScrollEnd={(event) => {
          if (event.target === event.currentTarget) go(nearestSlide(event.currentTarget))
        }}
        className="relative scrollbar-none flex min-w-0 snap-x snap-mandatory items-start overflow-x-auto overscroll-x-contain scroll-smooth rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:scroll-auto"
      >
        {slides.map(({ key, content }, position) => (
          <fieldset
            key={key}
            aria-roledescription={m.message_ui_slide()}
            aria-label={m.message_ui_slide_position({ position: position + 1, total: slides.length })}
            inert={position !== index}
            className="w-full min-w-0 shrink-0 snap-start snap-always"
          >
            <SlideShown value={visible && position === index}>{content}</SlideShown>
          </fieldset>
        ))}
      </section>
    </section>
  )
}
