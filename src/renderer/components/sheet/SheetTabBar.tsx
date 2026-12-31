import { ChevronDownIcon, PlusIcon } from "@hinacode/icons"
import { type KeyboardEvent, useState } from "react"
import { RiListUnordered } from "react-icons/ri"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx"

export type SheetTabInfo = { readonly id: string; readonly name: string }

const selectOnMount = (input: HTMLInputElement | null) => input?.select()

export function SheetTabBar({
  tabs,
  activeTabId,
  onSelectTab,
  onAddTab,
  onRenameTab,
  onDuplicateTab,
  onDeleteTab,
}: {
  tabs: ReadonlyArray<SheetTabInfo>
  activeTabId: string
  onSelectTab: (tabId: string) => void
  onAddTab: () => void
  onRenameTab: (tabId: string, name: string) => void
  onDuplicateTab: (tabId: string) => void
  onDeleteTab: (tabId: string) => void
}) {
  const [renaming, setRenaming] = useState<{ readonly id: string; readonly draft: string } | null>(null)

  const draftName = renaming?.draft.trim() ?? ""
  const nameTaken = tabs.some((tab) => tab.id !== renaming?.id && tab.name.toLowerCase() === draftName.toLowerCase())

  const commitRename = () => {
    if (renaming === null) return
    const target = tabs.find((tab) => tab.id === renaming.id)
    setRenaming(null)
    if (draftName !== "" && !nameTaken && target !== undefined && draftName !== target.name) {
      onRenameTab(renaming.id, draftName)
    }
  }

  const onRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter") {
      event.preventDefault()
      if (!nameTaken) commitRename()
    }
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      setRenaming(null)
    }
  }

  return (
    <div
      role="tablist"
      aria-label={m.sheet_tabs_label()}
      className="flex h-9 shrink-0 items-center gap-1 border-t border-border bg-background px-2"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={m.sheet_tab_add()}
        title={m.sheet_tab_add()}
        className="size-7 shrink-0"
        action={onAddTab}
      >
        <PlusIcon aria-hidden className="size-3.5" />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={m.sheet_tabs_all()}
              title={m.sheet_tabs_all()}
              className="size-7 shrink-0"
            />
          }
        >
          <RiListUnordered aria-hidden className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start">
          {tabs.map((tab) => (
            <DropdownMenuItem key={tab.id} onClick={() => onSelectTab(tab.id)}>
              <span className={cn("truncate", tab.id === activeTabId && "font-semibold")}>{tab.name}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
      <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId
          if (renaming?.id === tab.id) {
            return (
              <div key={tab.id} className="flex shrink-0 items-center gap-1.5">
                <input
                  ref={selectOnMount}
                  value={renaming.draft}
                  onChange={(event) => setRenaming({ id: tab.id, draft: event.target.value })}
                  onBlur={commitRename}
                  onKeyDown={onRenameKeyDown}
                  aria-label={m.sheet_tab_rename()}
                  aria-invalid={nameTaken}
                  className="h-7 w-28 shrink-0 rounded-md border border-ring bg-background px-2 text-xs font-medium text-foreground outline-none aria-invalid:border-destructive"
                />
                {nameTaken && (
                  <span role="alert" className="text-2xs text-destructive">
                    {m.sheet_tab_name_taken()}
                  </span>
                )}
              </div>
            )
          }
          return (
            <div
              key={tab.id}
              className={cn(
                "flex h-7 shrink-0 items-center rounded-md transition-colors",
                active
                  ? "selected-bar bg-muted text-foreground"
                  : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectTab(tab.id)}
                onDoubleClick={() => setRenaming({ id: tab.id, draft: tab.name })}
                className={cn(
                  "h-full max-w-36 truncate rounded-s-md ps-2.5 pe-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active ? "font-semibold" : "font-medium",
                )}
              >
                {tab.name}
              </button>
              {active && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <button
                        type="button"
                        aria-label={m.sheet_tab_menu({ name: tab.name })}
                        className="flex h-full items-center rounded-e-md pe-1.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      />
                    }
                  >
                    <ChevronDownIcon aria-hidden className="size-3" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="top" align="start">
                    <DropdownMenuItem onClick={() => setRenaming({ id: tab.id, draft: tab.name })}>
                      {m.sheet_tab_rename()}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => onDuplicateTab(tab.id)}>
                      {m.sheet_tab_duplicate()}
                    </DropdownMenuItem>
                    {tabs.length > 1 && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onClick={() => onDeleteTab(tab.id)}>
                          {m.sheet_tab_delete()}
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
