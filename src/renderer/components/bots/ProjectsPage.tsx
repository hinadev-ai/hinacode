import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { CloseIcon, PinIcon, PlusIcon, SearchIcon } from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type RefObject, useId, useRef, useState } from "react"
import { RiArrowUpDownLine } from "react-icons/ri"
import type { Project } from "../../../shared/domain.ts"
import { linkedFolders } from "../../lib/linkedFolders.ts"
import { projectNeedsYou, type ProjectOverview, useProjectOverviews } from "../../lib/projectOverviews.ts"
import { activeBotProjectsAtom, projectsAtom } from "../../lib/rpc.ts"
import { startThread } from "../../lib/startThread.ts"
import { m } from "../../paraglide/messages.js"
import { getLocale } from "../../paraglide/runtime.js"
import { loadAllPullRequestsAtom } from "../../stores/pullRequests.ts"
import { projectSorts, type ProjectSort, useProjectsPage } from "../../stores/projectsPage.ts"
import { isProjectPinned } from "../../stores/threads.ts"
import { BotDialog } from "../BotDialog.tsx"
import { ErrorNotice } from "../ErrorNotice.tsx"
import { ActivityTime, StatusIndicator } from "../SidebarThreadList.tsx"
import { Button } from "../ui/button.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx"
import { ScrollArea } from "../ui/scroll-area.tsx"
import { SkeletonList } from "../ui/skeleton.tsx"
import { ProjectLeadingMark, ProjectNameLine, projectStatusLabel } from "./ProjectLabel.tsx"
import { ProjectRowActions } from "./ProjectRowActions.tsx"

const sortLabels = {
  activity: m.projects_page_sort_activity,
  name: m.projects_page_sort_name,
} satisfies Record<ProjectSort, () => string>

const compare = {
  activity: (a: ProjectOverview, b: ProjectOverview) => b.activity.localeCompare(a.activity),
  name: (a: ProjectOverview, b: ProjectOverview) =>
    a.project.name.localeCompare(b.project.name, getLocale(), { numeric: true }),
} satisfies Record<ProjectSort, (a: ProjectOverview, b: ProjectOverview) => number>

const focusOnMount = (input: HTMLInputElement | null) => input?.focus()

export function ProjectsPage() {
  useAtomValue(loadAllPullRequestsAtom)
  const result = useAtomValue(projectsAtom)
  const refresh = useAtomRefresh(projectsAtom)
  const [query, setQuery] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const searchButtonRef = useRef<HTMLButtonElement>(null)
  const newButtonRef = useRef<HTMLButtonElement>(null)
  const searchId = useId()
  const closeSearch = () => {
    setQuery(null)
    searchButtonRef.current?.focus()
  }

  return (
    <ScrollArea className="@container min-h-0 min-w-0 flex-1">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pt-8 pb-10 @sm:px-6">
        <header className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 flex-1 truncate text-2xl font-semibold">{m.bots_title()}</h1>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                ref={searchButtonRef}
                variant="ghost"
                size="icon"
                aria-label={m.projects_page_search_label()}
                title={m.projects_page_search_label()}
                aria-expanded={query !== null}
                aria-controls={query === null ? undefined : searchId}
                onClick={() => (query === null ? setQuery("") : closeSearch())}
                className="aria-expanded:bg-muted"
              >
                <SearchIcon aria-hidden />
              </Button>
              <SortMenu />
              <Button ref={newButtonRef} action={() => setCreating(true)} className="ms-1">
                <PlusIcon aria-hidden />
                {m.bot_dialog_title()}
              </Button>
            </div>
          </div>
          {query !== null && (
            <div className="flex h-8 items-center gap-1.5 rounded-lg border border-input bg-transparent ps-2.5 pe-1.5 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring dark:bg-foreground/5">
              <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <input
                id={searchId}
                ref={focusOnMount}
                type="search"
                aria-label={m.projects_page_search_label()}
                placeholder={m.projects_page_search_placeholder()}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return
                  event.preventDefault()
                  event.stopPropagation()
                  if (query === "") closeSearch()
                  else setQuery("")
                }}
                className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
              />
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.projects_page_search_close()}
                onClick={closeSearch}
                className="text-muted-foreground"
              >
                <CloseIcon aria-hidden className="size-3" />
              </Button>
            </div>
          )}
        </header>
        {AsyncResult.builder(result)
          .onInitial(() => <SkeletonList label={m.sidebar_loading()} rowClassName="h-14" />)
          .onFailure((cause) => (
            <div className="flex flex-col items-start gap-2">
              <ErrorNotice
                cause={Cause.squash(cause)}
                describe={(message) => m.projects_page_load_failed({ message })}
              />
              <Button variant="outline" size="sm" onClick={refresh}>
                {m.common_retry()}
              </Button>
            </div>
          ))
          .onSuccess((projects) => (
            <ProjectList
              projects={projects}
              query={(query ?? "").trim().toLocaleLowerCase()}
              onClearSearch={closeSearch}
              focusAfterRemoval={newButtonRef}
            />
          ))
          .orNull()}
      </div>
      <BotDialog open={creating} onOpenChange={setCreating} finalFocus={newButtonRef} />
    </ScrollArea>
  )
}

function SortMenu() {
  const sort = useProjectsPage((state) => state.sort)
  const setSort = useProjectsPage((state) => state.setSort)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={m.projects_page_sort_label()}
            title={m.projects_page_sort_label()}
          />
        }
      >
        <RiArrowUpDownLine aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{m.projects_page_sort_label()}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={sort} onValueChange={(value: ProjectSort) => setSort(value)}>
            {projectSorts.map((value) => (
              <DropdownMenuRadioItem key={value} value={value} closeOnClick>
                {sortLabels[value]()}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface ProjectListProps {
  readonly projects: ReadonlyArray<Project>
  readonly query: string
  readonly onClearSearch: () => void
  readonly focusAfterRemoval: RefObject<HTMLElement | null>
}

function ProjectList({ projects, query, onClearSearch, focusAfterRemoval }: ProjectListProps) {
  const sort = useProjectsPage((state) => state.sort)
  const rows = useProjectOverviews(useAtomValue(activeBotProjectsAtom)).map((overview) => ({
    overview,
    folders: linkedFolders(overview.project, projects).map(({ name }) => name),
  }))
  if (rows.length === 0)
    return (
      <div className="flex flex-col gap-1 py-12 text-center text-balance">
        <h2 className="text-sm font-medium">{m.projects_page_empty()}</h2>
        <p className="text-sm text-muted-foreground">{m.bots_empty()}</p>
      </div>
    )
  const shown = rows
    .filter(({ overview, folders }) =>
      [overview.project.name, ...folders].some((name) => name.toLocaleLowerCase().includes(query)),
    )
    .toSorted((a, b) => compare[sort](a.overview, b.overview))
  if (shown.length === 0)
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <output className="text-sm text-muted-foreground">{m.projects_page_no_matches()}</output>
        <Button variant="outline" size="sm" onClick={onClearSearch}>
          {m.search_clear()}
        </Button>
      </div>
    )
  return (
    <ul aria-label={m.bots_title()} className="-mx-2 flex flex-col gap-0.5">
      {shown.map(({ overview, folders }) => (
        <ProjectsPageRow
          key={overview.project.id}
          overview={overview}
          folders={folders}
          focusAfterRemoval={focusAfterRemoval}
        />
      ))}
    </ul>
  )
}

interface ProjectsPageRowProps {
  readonly overview: ProjectOverview
  readonly folders: ReadonlyArray<string>
  readonly focusAfterRemoval: RefObject<HTMLElement | null>
}

function ProjectsPageRow({ overview, folders, focusAfterRemoval }: ProjectsPageRowProps) {
  const { project, chat, status, activity } = overview
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
  const folderNames = folders.length === 0 ? m.projects_page_no_folders() : folders.join(" · ")
  const label = projectStatusLabel(status)

  return (
    <li>
      <div
        data-menu-open={menuOpen}
        onContextMenu={(event) => {
          if (!event.currentTarget.contains(event.target as Node)) return
          event.preventDefault()
          setMenuOpen(true)
        }}
        className="group/project flex items-center gap-0.5 rounded-lg pe-2 hover:bg-muted/60 data-[menu-open=true]:bg-muted/60"
      >
        <Button
          variant="ghost"
          action={() => startThread(project, navigate)}
          className="h-auto min-w-0 flex-1 justify-start gap-3 px-3 py-2.5 text-sm font-normal hover:bg-transparent dark:hover:bg-transparent"
        >
          <ProjectLeadingMark project={project} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <ProjectNameLine project={project} />
              {isProjectPinned(chat) && (
                <span title={m.sidebar_pinned()} className="inline-flex shrink-0 text-muted-foreground">
                  <PinIcon aria-hidden className="size-3" />
                  <span className="sr-only">{m.sidebar_pinned()}</span>
                </span>
              )}
            </span>
            <span dir="auto" title={folderNames} className="truncate text-start text-xs text-muted-foreground">
              {folderNames}
            </span>
          </span>
          <span className="flex max-w-2/5 shrink-0 flex-col items-end gap-0.5 text-xs text-muted-foreground">
            <ActivityTime updatedAt={activity} snoozedUntil={null} />
            {label !== null && (
              <span
                data-needs-you={projectNeedsYou(overview)}
                className="flex max-w-full min-w-0 items-center gap-1 data-[needs-you=true]:text-foreground"
              >
                <StatusIndicator state={status.state} label={label} />
                <span aria-hidden title={label} className="min-w-0 truncate">
                  {label}
                </span>
              </span>
            )}
          </span>
        </Button>
        <div className="flex w-13 shrink-0 items-center justify-end gap-0.5">
          <ProjectRowActions
            project={project}
            chat={chat}
            menuOpen={menuOpen}
            onMenuOpenChange={setMenuOpen}
            removedOnPinChange={false}
            focusAfterRemoval={focusAfterRemoval}
          />
        </div>
      </div>
    </li>
  )
}
