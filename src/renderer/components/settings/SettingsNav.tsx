import { useNavigate, useRouter, useSearch } from "@tanstack/react-router"
import { useState } from "react"
import { usePanelLayout } from "../../lib/panelLayout.ts"
import { SIDEBAR_BOUNDS, SIDEBAR_DEFAULT_WIDTH } from "../../lib/panelSize.ts"
import { inBrowser } from "../../lib/runtime.ts"
import { m } from "../../paraglide/messages.js"
import { useUi } from "../../stores/ui.ts"
import { WorkspaceSash } from "../WorkspaceSash.tsx"
import { Button } from "../ui/button.tsx"
import { Input } from "../ui/input.tsx"
import { ScrollArea } from "../ui/scroll-area.tsx"
import {
  ArrowLeftIcon,
  BellIcon,
  BoltIcon,
  BranchIcon,
  CpuIcon,
  FlaskIcon,
  type IconComponent,
  KeyboardIcon,
  LinkIcon,
  PackageIcon,
  PaletteIcon,
  PlugIcon,
  ServerIcon,
  SettingsIcon,
  ToolsIcon,
} from "@hinacode/icons"

interface SettingsPage {
  readonly id: string
  readonly scope: "app" | "environment"
  readonly label: () => string
  readonly description?: () => string
  readonly icon: IconComponent
  readonly keywords: ReadonlyArray<() => string>
  readonly fill?: boolean
  readonly desktopOnly?: boolean
}

const settingsPages: ReadonlyArray<SettingsPage> = [
  {
    id: "general",
    scope: "app",
    label: m.settings_general,
    icon: SettingsIcon,
    keywords: [m.settings_language],
  },
  {
    id: "appearance",
    scope: "app",
    label: m.settings_appearance,
    icon: PaletteIcon,
    keywords: [m.settings_theme, m.settings_contrast, m.settings_font_size],
  },
  {
    id: "notifications",
    scope: "app",
    label: m.settings_notifications,
    description: m.settings_notifications_hint,
    icon: BellIcon,
    keywords: [
      m.settings_notifications_completed,
      m.settings_notifications_needs_input,
      m.settings_notifications_failed,
      m.settings_notifications_sound,
    ],
  },
  {
    id: "keybindings",
    scope: "app",
    label: m.settings_keybindings,
    description: m.settings_keybindings_hint,
    icon: KeyboardIcon,
    keywords: [],
  },
  {
    id: "providers",
    scope: "environment",
    label: m.settings_providers,
    description: m.settings_models_hint,
    icon: CpuIcon,
    fill: true,
    keywords: [
      m.settings_new_threads,
      m.settings_default_model,
      m.settings_default_account,
      m.settings_default_access,
      m.settings_model_shown,
      m.settings_auto_compact,
      m.settings_text_generation_model,
      m.settings_guide_model,
      m.settings_magpie_gateway,
      m.settings_sakana_connection,
    ],
  },
  {
    id: "worktrees",
    scope: "environment",
    label: m.settings_worktrees,
    description: m.settings_worktrees_description,
    icon: BranchIcon,
    keywords: [
      m.settings_worktree_root,
      m.settings_branch_naming,
      m.settings_archive,
      m.settings_archive_when_merged,
      m.settings_archive_settle_idle,
      m.settings_archive_after_settled,
      m.settings_archive_remove_worktree,
    ],
  },
  {
    id: "integrations",
    scope: "environment",
    label: m.settings_integrations,
    icon: PlugIcon,
    keywords: [m.settings_github_label, m.settings_linear_label],
  },
  {
    id: "routines",
    scope: "environment",
    label: m.settings_routines,
    description: m.routines_description,
    icon: BoltIcon,
    keywords: [m.routines_bind_label],
  },
  {
    id: "connections",
    scope: "app",
    label: m.settings_connections,
    description: m.environments_description,
    icon: ServerIcon,
    keywords: [m.environment_relay_title, m.environment_pairing_url_label, m.settings_remote, m.remote_enable_label],
  },
  {
    id: "sandboxes",
    scope: "app",
    desktopOnly: true,
    label: m.settings_sandboxes,
    description: m.sandboxes_description,
    icon: PackageIcon,
    keywords: [m.settings_boat_key_label, m.sandboxes_instabox_key_label, m.sandboxes_new_machine],
  },
  {
    id: "apps",
    scope: "app",
    desktopOnly: true,
    label: m.apps_title,
    description: m.apps_description,
    icon: LinkIcon,
    keywords: [m.apps_url_label, m.apps_connect_title, m.apps_connected_title],
  },
  {
    id: "services",
    scope: "app",
    desktopOnly: true,
    label: m.services_title,
    description: m.services_description,
    icon: ToolsIcon,
    keywords: [m.services_url_label, m.services_add_title],
  },
  {
    id: "experimental",
    scope: "environment",
    label: m.settings_experimental,
    description: m.settings_experimental_hint,
    icon: FlaskIcon,
    keywords: [m.settings_tiny_vm, m.settings_devices],
  },
]

export const visibleSettingsPages = () =>
  inBrowser() ? settingsPages.filter((page) => !page.desktopOnly) : settingsPages

export const settingsPageOf = (id: string | undefined) => {
  const pages = visibleSettingsPages()
  return pages.find((page) => page.id === id) ?? pages[0]!
}

export function useLeaveSettings() {
  const navigate = useNavigate()
  const { history } = useRouter()
  const onSettings = () => history.location.pathname === "/settings"
  return () => {
    while (onSettings() && history.canGoBack()) history.back()
    if (onSettings()) void navigate({ to: "/" })
  }
}

interface SearchResult {
  readonly page: SettingsPage
  readonly setting?: string
}

const search = (pages: ReadonlyArray<SettingsPage>, query: string): ReadonlyArray<SearchResult> => {
  const matches = (text: string) => text.toLocaleLowerCase().includes(query)
  return pages.flatMap((page) =>
    matches(page.label())
      ? [{ page }]
      : page.keywords
          .map((keyword) => keyword())
          .filter(matches)
          .map((setting) => ({ page, setting })),
  )
}

export function SettingsNav() {
  const { page: pageId } = useSearch({ strict: false })
  const current = settingsPageOf(pageId)
  const navigate = useNavigate()
  const onLeave = useLeaveSettings()
  const onOpen = (id: string) =>
    void navigate({ to: "/settings", search: (previous) => ({ ...previous, page: id }), replace: true })
  const compact = usePanelLayout() === "compact"
  const sidebarOpen = useUi((state) => state.sidebarOpen)
  const sidebarWidth = useUi((state) => state.sidebarWidth)
  const setSidebarWidth = useUi((state) => state.setSidebarWidth)
  const [query, setQuery] = useState("")
  const trimmed = query.trim().toLocaleLowerCase()
  const pages = visibleSettingsPages()
  const results: ReadonlyArray<SearchResult> = trimmed === "" ? pages.map((page) => ({ page })) : search(pages, trimmed)

  return (
    <nav
      aria-label={m.settings_sections()}
      hidden={!compact && !sidebarOpen}
      data-workspace-pane={compact ? undefined : "sidebar"}
      data-compact={compact}
      style={compact ? undefined : { width: sidebarWidth, minWidth: SIDEBAR_BOUNDS.min, maxWidth: SIDEBAR_BOUNDS.max }}
      className="relative flex min-h-0 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground data-[compact=false]:flex-1 data-[compact=true]:w-52 glass:bg-sidebar/(--glass-chrome-alpha)"
    >
      <div className="flex flex-col gap-1 px-2 pt-2 pb-1">
        <Button variant="ghost" size="sm" onClick={onLeave} className="justify-start text-muted-foreground">
          <ArrowLeftIcon aria-hidden />
          {m.settings_back()}
        </Button>
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            const first = results[0]
            if (event.key === "Enter" && !event.nativeEvent.isComposing && first) onOpen(first.page.id)
          }}
          aria-label={m.settings_search()}
          placeholder={m.settings_search()}
          className="h-7 text-sm glass:glass-field"
        />
      </div>
      <ScrollArea className="min-h-0 flex-1">
        {results.length === 0 ? (
          <p className="px-4 py-2 text-xs text-muted-foreground">{m.settings_search_empty()}</p>
        ) : (
          <ul className="flex flex-col gap-0.5 px-2 pt-1 pb-3">
            {results.map(({ page, setting }) => (
              <li key={`${page.id}:${setting ?? ""}`}>
                <button
                  type="button"
                  aria-current={page.id === current.id && setting === undefined ? "page" : undefined}
                  onClick={() => onOpen(page.id)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-sidebar-title-read pressable outline-none hover:bg-sidebar-row-hover hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:selected-bar aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium aria-[current=page]:text-sidebar-accent-foreground"
                >
                  <page.icon aria-hidden className="mt-0.5 size-4 shrink-0 self-start" />
                  {setting === undefined ? (
                    page.label()
                  ) : (
                    <span className="flex min-w-0 flex-col">
                      <span className="text-sidebar-foreground">{setting}</span>
                      <span className="text-xs">{page.label()}</span>
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </ScrollArea>
      {!compact && sidebarOpen && (
        <WorkspaceSash
          label={m.sidebar_resize()}
          pane="sidebar"
          edge="right"
          onReset={() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
        />
      )}
    </nav>
  )
}
