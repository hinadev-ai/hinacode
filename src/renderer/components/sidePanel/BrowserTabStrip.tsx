import { cn } from "cn"
import type { KeyboardEvent } from "react"
import { flushSync } from "react-dom"
import type { Thread } from "../../../shared/domain.ts"
import { m } from "../../paraglide/messages.js"
import { keepSelectedTabInView } from "../../lib/keepSelectedTabInView.ts"
import { scrollIntoViewNearest } from "../../lib/scrollIntoViewNearest.ts"
import { type BrowserTab, selectBrowserTabs, useBrowserTabs } from "../../stores/browserTabs.ts"
import { Button } from "../ui/button.tsx"
import { CloseIcon, GlobeIcon, PlusIcon } from "@hinacode/icons"

export const browserTabId = (threadId: string, tabId: string) => `browser-tab-${threadId}-${tabId}`
export const browserPanelId = (threadId: string, tabId: string) => `browser-page-${threadId}-${tabId}`

const tabLabel = (tab: BrowserTab) =>
  tab.title || (tab.url && (URL.parse(tab.url)?.host || tab.url)) || m.browser_new_tab()

export function BrowserTabStrip({ thread }: { thread: Thread }) {
  const threadId = thread.id
  const { tabs, activeId } = useBrowserTabs(selectBrowserTabs(threadId))

  const focusActiveTabAfter = (update: () => void) => {
    flushSync(update)
    const { activeId: next } = selectBrowserTabs(threadId)(useBrowserTabs.getState())
    document.getElementById(browserTabId(threadId, next))?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const store = useBrowserTabs.getState()
    const index = tabs.findIndex((tab) => tab.id === activeId)
    if (event.key === "Delete") {
      event.preventDefault()
      focusActiveTabAfter(() => store.closeTab(threadId, activeId))
      return
    }
    const target = {
      ArrowRight: tabs[(index + 1) % tabs.length],
      ArrowLeft: tabs.at(index - 1),
      Home: tabs[0],
      End: tabs.at(-1),
    }[event.key]
    if (!target) return
    event.preventDefault()
    focusActiveTabAfter(() => store.selectTab(threadId, target.id))
  }

  const closable = tabs.length > 1 || tabs[0]!.url !== null

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- in the WAI-ARIA tabs pattern the tabs take focus, not the list. */}
      <div
        ref={keepSelectedTabInView}
        role="tablist"
        aria-label={m.browser_tabs()}
        onKeyDown={onKeyDown}
        className="flex min-w-0 scrollbar-none items-center gap-1 overflow-x-auto"
      >
        {tabs.map((tab) => (
          <Tab key={tab.id} threadId={threadId} tab={tab} selected={tab.id === activeId} closable={closable} />
        ))}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={m.browser_new_tab()}
        title={m.browser_new_tab()}
        onClick={() => useBrowserTabs.getState().openTab(threadId)}
      >
        <PlusIcon aria-hidden />
      </Button>
    </div>
  )
}

interface TabProps {
  readonly threadId: string
  readonly tab: BrowserTab
  readonly selected: boolean
  readonly closable: boolean
}

function Tab({ threadId, tab, selected, closable }: TabProps) {
  const label = tabLabel(tab)
  const close = () => useBrowserTabs.getState().closeTab(threadId, tab.id)
  return (
    <div
      className={cn(
        "group relative flex h-8 w-44 min-w-24 shrink items-center rounded-md text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        selected && "bg-muted text-foreground hover:bg-muted",
      )}
    >
      <button
        type="button"
        ref={selected ? scrollIntoViewNearest : undefined}
        role="tab"
        id={browserTabId(threadId, tab.id)}
        aria-selected={selected}
        aria-keyshortcuts={closable ? "Delete" : undefined}
        aria-controls={browserPanelId(threadId, tab.id)}
        tabIndex={selected ? 0 : -1}
        title={label}
        onClick={() => useBrowserTabs.getState().selectTab(threadId, tab.id)}
        onAuxClick={(event) => {
          if (event.button === 1 && closable) close()
        }}
        className={cn(
          "flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-2.5 text-sm pressable outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          closable ? "pr-7" : "pr-2.5",
        )}
      >
        <GlobeIcon aria-hidden className="size-4 shrink-0" />
        <span className="truncate">{label}</span>
      </button>
      {closable && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          aria-label={m.browser_close_tab({ title: label })}
          title={m.browser_close_tab({ title: label })}
          onClick={close}
          className={cn(
            "absolute right-1 flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground",
            !selected && "invisible group-hover:visible",
          )}
        >
          <CloseIcon aria-hidden className="size-3.5" />
        </button>
      )}
    </div>
  )
}
