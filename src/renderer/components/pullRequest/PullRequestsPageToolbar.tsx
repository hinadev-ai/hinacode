import { useAtomSet } from "@effect/atom-react"
import { type FormEvent, startTransition, useId, useState, useTransition } from "react"
import type { PullRequestFilters, PullRequestInvolvement, SavedPullRequestView } from "../../lib/pullRequestFilters.ts"
import { refreshRepositoryPullRequestsAtom } from "../../lib/rpc.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { usePullRequestPage } from "../../stores/pullRequestPage.ts"
import { Button } from "../ui/button.tsx"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select.tsx"
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs.tsx"
import { ChevronDownIcon, RefreshIcon, SaveIcon, SearchIcon, TrashIcon } from "@hinacode/icons"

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
    <div className="flex shrink-0 items-center gap-1">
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

export function PullRequestsPageFilters() {
  const filters = usePullRequestPage((state) => state.filters)
  const setFilters = usePullRequestPage((state) => state.setFilters)
  const searchId = useId()

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex h-8 min-w-48 flex-1 items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30">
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
          placeholder={m.pr_page_search_placeholder()}
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
        />
      </div>
      <Tabs
        value={filters.involvement}
        onValueChange={(involvement: PullRequestInvolvement) => setFilters({ involvement })}
      >
        <TabsList aria-label={m.pr_page_involvement_label()}>
          {involvementOptions.map((option) => (
            <TabsTrigger key={option.value} value={option.value} className="px-2.5">
              {option.label()}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <FilterSelect
        label={m.pr_page_drafts_label()}
        options={draftOptions}
        value={filters.drafts}
        onChange={(drafts) => setFilters({ drafts })}
      />
      <FilterSelect
        label={m.pr_page_review_label()}
        options={reviewOptions}
        value={filters.review}
        onChange={(review) => setFilters({ review })}
      />
      <FilterSelect
        label={m.pr_page_checks_label()}
        options={checksOptions}
        value={filters.checks}
        onChange={(checks) => setFilters({ checks })}
      />
    </div>
  )
}

function FilterSelect<V extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: ReadonlyArray<{ value: V; label: () => string }>
  value: V
  onChange: (value: V) => void
}) {
  const items = options.map((option) => ({ value: option.value, label: option.label() }))
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(next) => {
        const option = options.find((candidate) => candidate.value === next)
        if (option) onChange(option.value)
      }}
    >
      <SelectTrigger aria-label={label} size="sm" className="h-8 w-auto">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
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
                <DropdownMenuRadioItem key={view.id} value={view.id}>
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
