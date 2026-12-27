import { Autocomplete } from "@base-ui/react/autocomplete"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { formatForDisplay, normalizeHotkey, useHotkeys } from "@tanstack/react-hotkeys"
import { useEffect, useRef, useState } from "react"
import { useCommandContext, useKeymap } from "../keybindings/useKeybindings.ts"
import { type RankedItem, rankPalette } from "../palette/rank.ts"
import { groupLabels, modeOf } from "../palette/modes.ts"
import type { PaletteContext, PaletteItem, PaletteSource } from "../palette/types.ts"
import { COMMAND_PREFIX, NEW_THREAD_PREFIX, SEARCH_PREFIX, usePalette } from "../palette/usePalette.ts"
import { m } from "../paraglide/messages.js"
import { useClouds } from "../lib/environments.ts"
import { useClientSettings } from "../lib/settings.ts"
import { useThreads } from "../stores/threads.ts"
import { returnFocus } from "../stores/ui.ts"
import { ChordKeys } from "./ChordKeys.tsx"
import { CloudMark } from "./CloudMark.tsx"
import { Badge } from "./ui/badge.tsx"
import { Dialog, DialogOverlay, DialogPortal } from "./ui/dialog.tsx"
import { Kbd } from "./ui/kbd.tsx"
import { CheckIcon, SearchIcon } from "@hinacode/icons"

type AsyncResult = Promise<ReadonlyArray<PaletteItem>>

function usePaletteContext(): PaletteContext {
  const commandContext = useCommandContext()
  const keymap = useKeymap()
  const threads = useThreads((state) => state.byId)
  const clouds = useClouds()
  const { appearance } = useClientSettings()
  return { ...commandContext, keymap, threads, clouds, theme: appearance.theme }
}

function useStaticPaletteItems(sources: ReadonlyArray<PaletteSource>) {
  const ctx = usePaletteContext()
  return sources.flatMap((source) => {
    if (source.usesQuery) return []
    const result = source.items("", ctx)
    return result instanceof Promise ? [] : result
  })
}

function useQuerySourceItems(sources: ReadonlyArray<PaletteSource>, query: string, ctx: PaletteContext) {
  const results = sources.flatMap((source) => (source.usesQuery ? [source.items(query, ctx)] : []))
  const [settled, setSettled] = useState<ReadonlyMap<AsyncResult, ReadonlyArray<PaletteItem>>>(new Map())
  const pending = results.filter((result): result is AsyncResult => result instanceof Promise && !settled.has(result))

  useEffect(() => {
    if (pending.length === 0) return
    let current = true
    for (const promise of pending) {
      void promise.then((items) => {
        if (!current) return
        // oxlint-disable-next-line hinacode/no-promise-state-in-effect -- sync sources show at once and async ones join as they settle; Suspense would hold every keystroke for the slowest source.
        setSettled((previous) =>
          previous.has(promise)
            ? previous
            : new Map([...previous].filter(([key]) => results.includes(key))).set(promise, items),
        )
      })
    }
    return () => {
      current = false
    }
  }, [pending, results])

  return results.flatMap((result) => (result instanceof Promise ? (settled.get(result) ?? []) : result))
}

const focusOnMount = (input: HTMLInputElement | null) => input?.focus()

function Highlighted({ text, matches }: { text: string; matches: ReadonlyArray<number> }) {
  if (matches.length === 0) return text
  const matched = new Set(matches)
  const runs: Array<{ text: string; hit: boolean }> = []
  for (let index = 0; index < text.length; index++) {
    const hit = matched.has(index)
    const last = runs.at(-1)
    if (last?.hit === hit) last.text += text[index]
    else runs.push({ text: text[index] ?? "", hit })
  }
  return runs.map((run, index) =>
    run.hit ? (
      <mark key={index} className="bg-transparent font-semibold text-foreground">
        {run.text}
      </mark>
    ) : (
      <span key={index}>{run.text}</span>
    ),
  )
}

function PaletteResult({ entry, onChoose }: { entry: RankedItem; onChoose: (item: PaletteItem) => void }) {
  const { item } = entry
  return (
    <Autocomplete.Item
      value={entry}
      onClick={() => onChoose(item)}
      className="flex min-h-9 cursor-default [scroll-margin-block:0.25rem] items-center gap-2.5 rounded-lg px-2.5 text-sm outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:inset-ring data-highlighted:inset-ring-ring/50"
    >
      <span className="flex h-4 min-w-4 shrink-0 items-center justify-center">{item.icon}</span>
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="min-w-0 truncate">
          <Highlighted text={item.title} matches={entry.titleMatches} />
        </span>
        {item.label && (
          <Badge variant="outline" className="self-center text-muted-foreground">
            {item.label}
          </Badge>
        )}
        {item.cloud && (
          <span className="flex shrink-0 items-center gap-1 self-center text-xs text-muted-foreground">
            <CloudMark cloud={item.cloud} className="size-3.5" />
            <span aria-hidden>{item.cloud.name}</span>
          </span>
        )}
        {item.subtitle && (
          <span className="min-w-20 flex-1 truncate text-xs text-muted-foreground">
            <Highlighted text={item.subtitle} matches={entry.subtitleMatches} />
          </span>
        )}
      </span>
      {item.chord && <ChordKeys chord={item.chord} />}
      {item.checked && <CheckIcon aria-label={m.palette_current()} className="size-4 shrink-0 text-muted-foreground" />}
    </Autocomplete.Item>
  )
}

function PaletteBody({ onChoose }: { onChoose: (item: PaletteItem, remember: boolean) => void }) {
  const query = usePalette((state) => state.query)
  const { mode, query: modeQuery } = modeOf(query)
  return <PaletteModeView mode={mode} query={query} modeQuery={modeQuery} onChoose={onChoose} />
}

function PaletteModeView({
  mode,
  query,
  modeQuery,
  onChoose,
}: {
  mode: ReturnType<typeof modeOf>["mode"]
  query: string
  modeQuery: string
  onChoose: (item: PaletteItem, remember: boolean) => void
}) {
  const recent = usePalette((state) => state.recent)
  const ctx = usePaletteContext()

  const sources = mode.sources
  const remember = mode.rank === undefined
  const staticItems = useStaticPaletteItems(sources)
  const queryItems = useQuerySourceItems(sources, modeQuery, ctx)
  const items = queryItems.length === 0 ? staticItems : [...staticItems, ...queryItems]
  const ranked = mode.rank ? mode.rank(items, modeQuery) : rankPalette(items, modeQuery, recent)
  const order = modeQuery === "" ? mode.groupOrder : undefined
  const groups = order ? ranked.toSorted((a, b) => order.indexOf(a.group) - order.indexOf(b.group)) : ranked
  const choose = (item: PaletteItem) => onChoose(item, remember)
  useHotkeys(
    mode.runsChords
      ? staticItems.flatMap((item) =>
          item.chord ? [{ hotkey: normalizeHotkey(item.chord), callback: () => choose(item) }] : [],
        )
      : [],
  )

  return (
    <Autocomplete.Root
      open
      inline
      items={groups}
      filter={null}
      autoHighlight="always"
      keepHighlight
      value={query}
      onValueChange={(value, details) => {
        // FIXME: Base UI puts the chosen item's title in the field while the palette closes
        if (details.reason !== "item-press") usePalette.getState().setQuery(value)
      }}
      itemToStringValue={(entry: RankedItem) => entry.item.title}
    >
      <div className="flex items-center gap-2.5 border-b border-border px-3.5">
        <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {/* FIXME: Base UI Dialog focuses a frame late, which would drop an Enter pressed right after opening */}
        <Autocomplete.Input
          ref={focusOnMount}
          aria-label={m.palette_search_label()}
          placeholder={mode.placeholder()}
          onKeyDown={(event) => {
            // FIXME: Base UI's always-open list takes Escape for itself and keeps the dialog up
            if (event.key === "Escape") usePalette.getState().hide()
          }}
          className="h-12 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
      </div>
      <Autocomplete.Empty className="px-3.5 py-6 text-center text-sm text-muted-foreground empty:hidden">
        {m.palette_empty()}
      </Autocomplete.Empty>
      <Autocomplete.List className="min-h-0 scroll-fade-y scroll-py-1 scrollbar-gutter-stable overflow-y-auto overscroll-contain p-1.5 data-empty:hidden">
        {(group: (typeof groups)[number]) => (
          <Autocomplete.Group key={group.group} items={group.items} className="not-last:mb-1.5">
            <Autocomplete.GroupLabel className="px-2.5 pt-1.5 pb-1 text-xs font-medium text-muted-foreground select-none">
              {groupLabels[group.group]()}
            </Autocomplete.GroupLabel>
            <Autocomplete.Collection>
              {(entry: RankedItem) => <PaletteResult key={entry.item.id} entry={entry} onChoose={choose} />}
            </Autocomplete.Collection>
          </Autocomplete.Group>
        )}
      </Autocomplete.List>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/30 px-3 py-1.5 text-2xs text-muted-foreground select-none">
        <div className="flex items-center gap-2">
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => usePalette.getState().setQuery(COMMAND_PREFIX)}
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-accent hover:text-foreground"
          >
            <Kbd>{COMMAND_PREFIX}</Kbd>
            <span>{m.palette_group_commands()}</span>
          </button>
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => usePalette.getState().setQuery(SEARCH_PREFIX)}
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-accent hover:text-foreground"
          >
            <Kbd>{SEARCH_PREFIX}</Kbd>
            <span>{m.palette_mode_text()}</span>
          </button>
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => usePalette.getState().setQuery(NEW_THREAD_PREFIX)}
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-accent hover:text-foreground"
          >
            <Kbd>{NEW_THREAD_PREFIX}</Kbd>
            <span>{m.command_thread_new()}</span>
          </button>
        </div>
        <div aria-hidden className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1">
            <Kbd>↑↓</Kbd>
            <span>{m.palette_hint_navigate()}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Kbd>↵</Kbd>
            <span>{m.palette_hint_select()}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Kbd>{formatForDisplay("Escape")}</Kbd>
            <span>{m.common_close()}</span>
          </span>
        </div>
      </div>
    </Autocomplete.Root>
  )
}

export function CommandPalette() {
  const open = usePalette((state) => state.open)
  const openRequest = usePalette((state) => state.openRequest)
  const chosen = useRef<{ item: PaletteItem; remember: boolean } | null>(null)

  const choose = (item: PaletteItem, remember: boolean) => {
    chosen.current = { item, remember }
    usePalette.getState().hide()
  }

  // FIXME: Base UI returns focus a frame after the close completes, which would steal focus from the chosen item
  const runChosen = (isOpen: boolean) => {
    const choice = chosen.current
    chosen.current = null
    if (isOpen || !choice) return
    if (choice.remember) usePalette.getState().remember(choice.item.id)
    requestAnimationFrame(() => choice.item.run())
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? undefined : usePalette.getState().hide())}
      onOpenChangeComplete={runChosen}
    >
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Viewport className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12dvh]">
          <DialogPrimitive.Popup
            aria-label={m.palette_label()}
            finalFocus={returnFocus}
            className="flex max-h-[min(30rem,76dvh)] w-full max-w-xl flex-col overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-lg ring-1 ring-foreground/10 outline-none"
          >
            <PaletteBody key={openRequest} onChoose={choose} />
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPortal>
    </Dialog>
  )
}
