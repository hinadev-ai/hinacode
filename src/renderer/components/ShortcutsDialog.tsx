import { useNavigate } from "@tanstack/react-router"
import { useState } from "react"
import { CloseIcon, SearchIcon, SettingsIcon } from "@hinacode/icons"
import { type Command, commands, isCommandAvailable } from "../keybindings/commands.ts"
import { useKeymap } from "../keybindings/useKeybindings.ts"
import { useSettings } from "../lib/settings.ts"
import { m } from "../paraglide/messages.js"
import { returnFocus, useUi } from "../stores/ui.ts"
import { ChordKeys } from "./ChordKeys.tsx"
import { Button } from "./ui/button.tsx"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog.tsx"

type ShortcutGroupId = "general" | "threads" | "panels" | "terminal"

const groupOrder: ReadonlyArray<ShortcutGroupId> = ["general", "threads", "panels", "terminal"]

const groupLabel: Record<ShortcutGroupId, () => string> = {
  general: m.shortcuts_group_general,
  threads: m.shortcuts_group_threads,
  panels: m.shortcuts_group_panels,
  terminal: m.shortcuts_group_terminal,
}

const groupOf = (command: Command): ShortcutGroupId => {
  if (command.id.startsWith("terminal.")) return "terminal"
  if (command.id.startsWith("view.") || command.id.startsWith("panelTab.") || command.id.startsWith("sidePanel."))
    return "panels"
  if (
    command.id.startsWith("thread.") ||
    command.id.startsWith("workspaceTab.") ||
    command.id.startsWith("navigation.") ||
    command.id.startsWith("turn.") ||
    command.id.startsWith("composer.") ||
    command.id.startsWith("search.")
  )
    return "threads"
  return "general"
}

function ShortcutsBody({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const keymap = useKeymap()
  const { experimental } = useSettings(null)
  const [query, setQuery] = useState("")
  const needle = query.trim().toLocaleLowerCase()

  const visible = commands.filter((command) => {
    if (!isCommandAvailable(command, experimental)) return false
    const chord = keymap[command.id]
    if (!chord) return false
    if (needle === "") return true
    return command.title().toLocaleLowerCase().includes(needle) || chord.toLocaleLowerCase().includes(needle)
  })

  const grouped = groupOrder
    .map((group) => ({ group, items: visible.filter((command) => groupOf(command) === group) }))
    .filter((section) => section.items.length > 0)

  const openKeybindings = async () => {
    onClose()
    await navigate({ to: "/settings", search: { page: "keybindings" } })
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{m.shortcuts_dialog_title()}</DialogTitle>
        <DialogDescription>{m.shortcuts_dialog_description()}</DialogDescription>
      </DialogHeader>
      <div className="flex h-8 items-center gap-1.5 rounded-lg border border-input bg-transparent ps-2.5 pe-1.5 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30">
        <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query !== "") {
              event.preventDefault()
              event.stopPropagation()
              setQuery("")
            }
          }}
          aria-label={m.shortcuts_dialog_search()}
          placeholder={m.shortcuts_dialog_search()}
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
        />
        {query !== "" && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={m.search_clear()}
            action={() => setQuery("")}
            className="size-5 shrink-0 animate-fade-in text-muted-foreground hover:text-foreground"
          >
            <CloseIcon aria-hidden className="size-3" />
          </Button>
        )}
      </div>
      <div className="max-h-[min(24rem,52dvh)] scroll-fade-y scrollbar-gutter-stable overflow-y-auto overscroll-contain pe-1">
        {grouped.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{m.shortcuts_dialog_empty()}</p>
        ) : (
          <div className="flex flex-col gap-4 py-1">
            {grouped.map(({ group, items }) => (
              <section key={group} aria-labelledby={`shortcuts-${group}`} className="flex flex-col gap-1">
                <h3 id={`shortcuts-${group}`} className="px-1 text-xs font-medium text-muted-foreground select-none">
                  {groupLabel[group]()}
                </h3>
                <dl className="flex flex-col divide-y divide-border/50">
                  {items.map((command) => (
                    <div key={command.id} className="flex items-center justify-between gap-3 px-1 py-1.5 text-sm">
                      <dt className="min-w-0 truncate">{command.title()}</dt>
                      <dd className="shrink-0">
                        <ChordKeys chord={keymap[command.id] ?? ""} />
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" action={openKeybindings}>
          <SettingsIcon aria-hidden />
          {m.shortcuts_dialog_customize()}
        </Button>
      </DialogFooter>
    </>
  )
}

export function ShortcutsDialog() {
  const open = useUi((state) => state.shortcutsOpen)
  const openCount = useUi((state) => state.shortcutsOpenCount)
  const setOpen = useUi((state) => state.setShortcutsOpen)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent finalFocus={returnFocus} className="max-w-lg">
        <ShortcutsBody key={openCount} onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  )
}
