import { useAtomSet } from "@effect/atom-react"
import { useAutoAnimate } from "@formkit/auto-animate/react"
import { type FormEvent, type ReactNode, startTransition, useId, useState, useTransition } from "react"
import type { PullRequestListItem } from "../../../shared/domain.ts"
import { listMotion } from "../../lib/listMotion.ts"
import {
  defaultPullRequestFilters,
  isReadyToMerge,
  needsAttention,
  type PullRequestFilters,
  type PullRequestGroupMode,
  type PullRequestInvolvement,
  type PullRequestLens,
  type SavedPullRequestView,
} from "../../lib/pullRequestFilters.ts"
import { refreshRepositoryPullRequestsAtom } from "../../lib/rpc.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { usePullRequestPage } from "../../stores/pullRequestPage.ts"
import { Button } from "../ui/button.tsx"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog.tsx"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx"
import { Field, FieldLabel } from "../ui/field.tsx"
import { Input } from "../ui/input.tsx"
import {
  ChatIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  CloseIcon,
  FilterFillIcon,
  FilterIcon,
  FolderIcon,
  PulseIcon,
  RefreshIcon,
  SaveIcon,
  SearchIcon,
  TrashIcon,
  WarningIcon,
} from "@hinacode/icons"

const involvementOptions = [
  { value: "all", label: m.pr_page_involvement_all },
  { value: "reviewing", label: m.pr_page_involvement_reviewing },
  { value: "authored", label: m.pr_page_involvement_authored },
] satisfies ReadonlyArray<{ value: PullRequestInvolvement; label: () => string }>

const draftOptions = [
  { value: "all", label: m.pr_page_drafts_all },
  { value: "only", label: m.pr_page_drafts_only },
  { value: "hide", label: m.pr_page_drafts_hide },
] satisfies ReadonlyArray<{ value: PullRequestFilters["drafts"]; label: () => string }>

const reviewOptions = [
  { value: "any", label: m.pr_page_review_any },
  { value: "approved", label: m.pr_page_review_approved },
  { value: "changesRequested", label: m.pr_page_review_changes_requested },
  { value: "reviewRequired", label: m.pr_page_review_required },
  { value: "none", label: m.pr_page_review_none },
] satisfies ReadonlyArray<{ value: PullRequestFilters["review"]; label: () => string }>

const checksOptions = [
  { value: "any", label: m.pr_page_checks_any },
  { value: "passing", label: m.pr_page_checks_passing },
  { value: "failing", label: m.pr_page_checks_failing },
  { value: "pending", label: m.pr_page_checks_pending },
  { value: "none", label: m.pr_page_checks_none },
] satisfies ReadonlyArray<{ value: PullRequestFilters["checks"]; label: () => string }>

const focusOnMount = (input: HTMLInputElement | null) => input?.focus()

const sameFilters = (left: PullRequestFilters, right: PullRequestFilters) =>
  (Object.keys(left) as Array<keyof PullRequestFilters>).every((key) => left[key] === right[key])

export function PullRequestsPageActions({ projectIds }: { projectIds: ReadonlyArray<string> }) {
  const refresh = useAtomSet(refreshRepositoryPullRequestsAtom, { mode: "promise" })
  const [refreshing, startRefresh] = useTransition()
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <ViewsMenu />
      <Button
        variant="ghost"
        size="sm"
        disabled={projectIds.length === 0 || refreshing}
        onClick={() => startRefresh(() => refresh(projectIds))}
      >
        <RefreshIcon aria-hidden className={cn(refreshing && "animate-spin motion-reduce:animate-none")} />
        {m.pr_page_refresh()}
      </Button>
    </div>
  )
}

export interface PullRequestToolbarStats {
  readonly all: number
  readonly reviewing: number
  readonly authored: number
  readonly attention: number
  readonly ready: number
  readonly threads: number
}

export const computeToolbarStats = (
  items: ReadonlyArray<PullRequestListItem>,
  linkedThreads: ReadonlyMap<string, string>,
): PullRequestToolbarStats => ({
  all: items.length,
  reviewing: items.filter((item) => item.viewerReviewRequested).length,
  authored: items.filter((item) => item.viewerIsAuthor).length,
  attention: items.filter(needsAttention).length,
  ready: items.filter(isReadyToMerge).length,
  threads: items.filter((item) => linkedThreads.has(item.url)).length,
})

type ActiveLens = Exclude<PullRequestLens, "none">

const lensOptions = [
  { value: "attention", label: m.pr_page_lens_attention, icon: <WarningIcon aria-hidden className="text-attention" /> },
  { value: "ready", label: m.pr_page_lens_ready, icon: <CheckCircleIcon aria-hidden className="text-success" /> },
  { value: "threads", label: m.pr_page_lens_threads, icon: <ChatIcon aria-hidden className="text-pr-open" /> },
] satisfies ReadonlyArray<{ value: ActiveLens; label: () => string; icon: ReactNode }>

type SelectFilter = "involvement" | "drafts" | "review" | "checks"

const selectFilters = [
  { key: "involvement", label: m.pr_page_involvement_label, options: involvementOptions },
  { key: "drafts", label: m.pr_page_drafts_label, options: draftOptions },
  { key: "review", label: m.pr_page_review_label, options: reviewOptions },
  { key: "checks", label: m.pr_page_checks_label, options: checksOptions },
] satisfies ReadonlyArray<{
  key: SelectFilter
  label: () => string
  options: ReadonlyArray<{ value: string; label: () => string }>
}>

const groupOptions = {
  repository: { label: m.pr_page_group_repository, icon: FolderIcon },
  triage: { label: m.pr_page_group_triage, icon: PulseIcon },
} satisfies Record<PullRequestGroupMode, { label: () => string; icon: typeof FolderIcon }>

const groupModes = Object.keys(groupOptions) as Array<PullRequestGroupMode>

const optionLabel = (key: SelectFilter, value: string) =>
  selectFilters
    .find((filter) => filter.key === key)
    ?.options.find((option) => option.value === value)
    ?.label() ?? value

const activeFilterKeys = (filters: PullRequestFilters) =>
  selectFilters.map((filter) => filter.key).filter((key) => filters[key] !== defaultPullRequestFilters[key])

export function PullRequestsPageFilters({ stats }: { stats: PullRequestToolbarStats | null }) {
  const filters = usePullRequestPage((state) => state.filters)
  const setFilters = usePullRequestPage((state) => state.setFilters)
  const lens = usePullRequestPage((state) => state.lens)
  const searchId = useId()
  const [chipsRef] = useAutoAnimate(listMotion)
  const active = activeFilterKeys(filters)
  const activeLens = lensOptions.find((option) => option.value === lens)

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-input bg-transparent ps-2.5 pe-1.5 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30">
          <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <label htmlFor={searchId} className="sr-only">
            {m.pr_page_search_label()}
          </label>
          <input
            id={searchId}
            type="search"
            ref={focusOnMount}
            value={filters.query}
            onChange={(event) => setFilters({ query: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Escape" && filters.query !== "") {
                event.preventDefault()
                event.stopPropagation()
                setFilters({ query: "" })
              }
            }}
            placeholder={m.pr_page_search_placeholder()}
            className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
          />
          {filters.query !== "" && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={m.search_clear()}
              onClick={() => setFilters({ query: "" })}
              className="size-5 shrink-0 animate-fade-in text-muted-foreground hover:text-foreground"
            >
              <CloseIcon aria-hidden className="size-3" />
            </Button>
          )}
        </div>
        <FilterMenu stats={stats} activeCount={active.length + (activeLens ? 1 : 0)} />
        <GroupMenu />
      </div>
      {(active.length > 0 || activeLens !== undefined) && (
        <ul ref={chipsRef} aria-label={m.pr_page_active_filters()} className="flex flex-wrap items-center gap-1.5">
          {activeLens && (
            <ActiveFilterChip
              label={activeLens.label()}
              icon={activeLens.icon}
              onRemove={() => usePullRequestPage.getState().clearLens()}
            />
          )}
          {active.map((key) => (
            <ActiveFilterChip
              key={key}
              label={`${selectFilters.find((filter) => filter.key === key)!.label()}: ${optionLabel(key, filters[key])}`}
              onRemove={() => setFilters({ [key]: defaultPullRequestFilters[key] })}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

function ActiveFilterChip({ label, icon, onRemove }: { label: string; icon?: ReactNode; onRemove: () => void }) {
  return (
    <li className="flex h-6 items-center gap-1 rounded-full border border-border bg-muted/40 ps-2.5 pe-0.5 text-xs [&_svg:not([class*='size-'])]:size-3.5">
      {icon}
      <span className="max-w-60 truncate">{label}</span>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={m.pr_page_filter_remove({ name: label })}
        onClick={onRemove}
        className="size-5 rounded-full"
      >
        <CloseIcon aria-hidden className="size-3" />
      </Button>
    </li>
  )
}

function FilterMenu({ stats, activeCount }: { stats: PullRequestToolbarStats | null; activeCount: number }) {
  const filters = usePullRequestPage((state) => state.filters)
  const setFilters = usePullRequestPage((state) => state.setFilters)
  const lens = usePullRequestPage((state) => state.lens)
  const toggleLens = usePullRequestPage((state) => state.toggleLens)
  const clearLens = usePullRequestPage((state) => state.clearLens)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant={activeCount > 0 ? "secondary" : "outline"} size="sm" aria-label={m.pr_page_filter_label()} />
        }
      >
        {activeCount > 0 ? <FilterFillIcon aria-hidden /> : <FilterIcon aria-hidden />}
        {m.pr_page_filter()}
        {activeCount > 0 && <span className="font-mono text-2xs tabular-nums">{activeCount}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {lensOptions.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.value}
            checked={lens === option.value}
            closeOnClick
            onCheckedChange={() => toggleLens(option.value)}
          >
            {option.icon}
            <span className="min-w-0 flex-1 truncate">{option.label()}</span>
            {stats && (
              <span aria-hidden className="font-mono text-2xs text-muted-foreground tabular-nums">
                {stats[option.value]}
              </span>
            )}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        {selectFilters.map((filter) => (
          <DropdownMenuSub key={filter.key}>
            <DropdownMenuSubTrigger>
              <span className="min-w-0 flex-1 truncate">{filter.label()}</span>
              {filters[filter.key] !== defaultPullRequestFilters[filter.key] && (
                <span className="max-w-24 truncate text-xs text-muted-foreground">
                  {optionLabel(filter.key, filters[filter.key])}
                </span>
              )}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-52">
              <DropdownMenuRadioGroup
                value={filters[filter.key]}
                onValueChange={(value: string) => setFilters({ [filter.key]: value })}
              >
                {filter.options.map((option) => (
                  <DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick>
                    <span className="min-w-0 flex-1 truncate">{option.label()}</span>
                    {filter.key === "involvement" && stats && (
                      <span aria-hidden className="font-mono text-2xs text-muted-foreground tabular-nums">
                        {stats[option.value as PullRequestInvolvement]}
                      </span>
                    )}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ))}
        {activeCount > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                setFilters({ ...defaultPullRequestFilters, query: filters.query })
                clearLens()
              }}
            >
              <CloseIcon aria-hidden />
              {m.pr_page_clear_filters()}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function GroupMenu() {
  const groupBy = usePullRequestPage((state) => state.groupBy)
  const setGroupBy = usePullRequestPage((state) => state.setGroupBy)
  const current = groupOptions[groupBy]

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="outline" size="sm" aria-label={`${m.pr_page_group_label()}: ${current.label()}`} />}
      >
        <current.icon aria-hidden />
        {current.label()}
        <ChevronDownIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{m.pr_page_group_label()}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={groupBy} onValueChange={(value: PullRequestGroupMode) => setGroupBy(value)}>
            {groupModes.map((mode) => {
              const option = groupOptions[mode]
              return (
                <DropdownMenuRadioItem key={mode} value={mode} closeOnClick>
                  <option.icon aria-hidden />
                  {option.label()}
                </DropdownMenuRadioItem>
              )
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ViewsMenu() {
  const filters = usePullRequestPage((state) => state.filters)
  const views = usePullRequestPage((state) => state.views)
  const applyView = usePullRequestPage((state) => state.applyView)
  const deleteView = usePullRequestPage((state) => state.deleteView)
  const saveView = usePullRequestPage((state) => state.saveView)
  const [naming, setNaming] = useState(false)
  const current = views.find((view) => sameFilters(view.filters, filters))

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" />}>
          {m.pr_page_views()}
          <ChevronDownIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          {views.length === 0 ? (
            <p className="px-1.5 py-1 text-sm text-muted-foreground">{m.pr_page_views_empty()}</p>
          ) : (
            <DropdownMenuRadioGroup value={current?.id ?? null} onValueChange={(id: string) => applyView(id)}>
              {views.map((view) => (
                <DropdownMenuRadioItem key={view.id} value={view.id} closeOnClick>
                  <span className="min-w-0 truncate">{view.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => startTransition(() => setNaming(true))}>
            <SaveIcon aria-hidden />
            {m.pr_page_view_save()}
          </DropdownMenuItem>
          {views.length > 0 && <DeleteViewMenu views={views} onDelete={deleteView} />}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={naming} onOpenChange={setNaming}>
        <DialogContent className="max-w-md">
          <ViewNameForm
            onSubmit={(name) => {
              startTransition(() => setNaming(false))
              saveView(name)
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  )
}

function DeleteViewMenu({
  views,
  onDelete,
}: {
  views: ReadonlyArray<SavedPullRequestView>
  onDelete: (id: string) => void
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <TrashIcon aria-hidden />
        {m.pr_page_view_delete()}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-56">
        {views.map((view) => (
          <DropdownMenuItem key={view.id} variant="destructive" onClick={() => onDelete(view.id)}>
            <span className="min-w-0 truncate">{view.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

function ViewNameForm({ onSubmit }: { onSubmit: (name: string) => void }) {
  const [name, setName] = useState("")
  const inputId = useId()

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (name.trim() !== "") onSubmit(name.trim())
  }

  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{m.pr_page_view_save()}</DialogTitle>
      </DialogHeader>
      <Field>
        <FieldLabel htmlFor={inputId}>{m.pr_page_view_name()}</FieldLabel>
        <Input
          id={inputId}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={80}
          autoComplete="off"
        />
      </Field>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>{m.common_cancel()}</DialogClose>
        <Button type="submit" disabled={name.trim() === ""}>
          {m.pr_page_view_save_submit()}
        </Button>
      </DialogFooter>
    </form>
  )
}
