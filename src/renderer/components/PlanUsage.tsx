import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { RefreshIcon } from "@hinacode/icons"
import { AsyncResult } from "effect/reactivity"
import { useState } from "react"
import { RiProgress4Line } from "react-icons/ri"
import type { AccountLimits, AgentProfile, ProviderId } from "../../shared/agent.ts"
import type { LimitWindow } from "../../shared/limits.ts"
import {
  compactWindowLabel,
  formatResetCountdown,
  groupAccountLimits,
  remainingPercent,
  type UsageAccountEntry,
  type UsageProviderGroup,
  type UsageTone,
  usageTone,
} from "../../shared/planLimits.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { useClouds } from "../lib/environments.ts"
import { accountsAtom, callPromise, type EnvironmentId, limitsAtom } from "../lib/rpc.ts"
import { inBrowser } from "../lib/runtime.ts"
import { useSettings } from "../lib/settings.ts"
import { useNow } from "../lib/useNow.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { getLocale } from "../paraglide/runtime.js"
import { useUi } from "../stores/ui.ts"
import { ProviderIcon, providerLabel } from "./ProviderIcon.tsx"
import { Button } from "./ui/button.tsx"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.tsx"
import { Skeleton } from "./ui/skeleton.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"

interface RefreshTarget {
  readonly provider: ProviderId
  readonly accountId?: string | null
}

const refreshKeyOf = (target?: RefreshTarget) => {
  if (target === undefined) return "all"
  if (target.accountId === undefined) return `provider:${target.provider}`
  return `account:${target.provider}:${target.accountId ?? ""}`
}

const barToneClass: Record<UsageTone, string> = {
  healthy: "bg-success",
  attention: "bg-attention",
  danger: "bg-destructive",
}

const textToneClass: Record<UsageTone, string> = {
  healthy: "text-foreground",
  attention: "text-attention",
  danger: "text-destructive",
}

export function PlanUsageButton() {
  const open = useUi((state) => state.usageOpen)
  const setOpen = useUi((state) => state.setUsageOpen)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label={m.usage_title()} />}>
              <RiProgress4Line aria-hidden />
            </PopoverTrigger>
          }
        />
        <TooltipContent side="bottom">{m.usage_title()}</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" className="w-[22.5rem] max-w-[calc(100vw-1rem)] gap-0 overflow-hidden p-0">
        {open && <UsagePanel />}
      </PopoverContent>
    </Popover>
  )
}

function UsagePanel() {
  const clouds = useClouds()
  const connectedClouds = clouds.filter((cloud) => cloud.status === "connected")
  const environments: ReadonlyArray<{ readonly id: EnvironmentId; readonly label: string }> = [
    ...(!inBrowser() ? [{ id: null, label: m.environment_this_machine() }] : []),
    ...connectedClouds.map((cloud) => ({ id: cloud.id, label: cloud.name })),
  ]
  const [selectedEnv, setSelectedEnv] = useState<EnvironmentId>(environments[0]?.id ?? null)
  const activeEnvironment = environments.some((env) => env.id === selectedEnv)
    ? selectedEnv
    : (environments[0]?.id ?? null)

  return (
    <UsageEnvironmentView
      key={activeEnvironment ?? "local"}
      environment={activeEnvironment}
      environments={environments}
      onSelectEnvironment={setSelectedEnv}
    />
  )
}

function UsageEnvironmentView({
  environment,
  environments,
  onSelectEnvironment,
}: {
  environment: EnvironmentId
  environments: ReadonlyArray<{ readonly id: EnvironmentId; readonly label: string }>
  onSelectEnvironment: (environment: EnvironmentId) => void
}) {
  const atom = limitsAtom(environment)
  const result = useAtomValue(atom)
  const reload = useAtomRefresh(atom)
  const profiles = AsyncResult.getOrElse(useAtomValue(accountsAtom(environment)), (): ReadonlyArray<AgentProfile> => [])
  const settings = useSettings(environment)
  const [fresh, setFresh] = useState<{
    readonly over: ReadonlyArray<AccountLimits> | undefined
    readonly value: ReadonlyArray<AccountLimits>
  } | null>(null)
  const [refreshing, setRefreshing] = useState<string | null>(null)
  const [refreshError, setRefreshError] = useState<string | null>(null)

  const loaded = AsyncResult.isSuccess(result) ? result.value : undefined
  const entries = fresh !== null && fresh.over === loaded ? fresh.value : loaded

  const runRefresh = async (target?: RefreshTarget) => {
    const key = refreshKeyOf(target)
    setRefreshing(key)
    setRefreshError(null)
    try {
      const payload =
        target === undefined
          ? {}
          : target.accountId === undefined
            ? { provider: target.provider }
            : { provider: target.provider, accountId: target.accountId }
      const next = await callPromise("limits.refresh", payload, { environment })
      setFresh({ over: loaded, value: next })
      reload()
    } catch (cause) {
      setRefreshError(errorMessage(cause))
    } finally {
      setRefreshing((current) => (current === key ? null : current))
    }
  }

  return (
    <>
      <div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
        <PopoverTitle className="text-sm font-semibold">{m.usage_title()}</PopoverTitle>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.usage_refresh_all()}
                disabled={refreshing !== null}
                action={() => runRefresh()}
              >
                <RefreshIcon
                  aria-hidden
                  className={cn(refreshing === "all" && "animate-spin motion-reduce:animate-none")}
                />
              </Button>
            }
          />
          <TooltipContent side="bottom">{m.usage_refresh_all()}</TooltipContent>
        </Tooltip>
      </div>
      {environments.length > 1 && (
        <div className="flex gap-1 overflow-x-auto border-b border-border px-2.5 py-1.5">
          {environments.map((env) => {
            const active = env.id === environment
            return (
              <button
                key={env.id ?? "local"}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectEnvironment(env.id)}
                className={cn(
                  "shrink-0 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                  active
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {env.label}
              </button>
            )
          })}
        </div>
      )}
      <div className="max-h-[min(30rem,70vh)] scrollbar-gutter-stable overflow-y-auto bg-muted/40 p-2.5 dark:bg-background/40">
        {refreshError !== null && (
          <div
            role="alert"
            className="mb-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {m.usage_failed({ message: refreshError })}
          </div>
        )}
        {entries !== undefined ? (
          <UsageCardList
            entries={entries}
            profiles={profiles}
            defaultAccountNames={settings.defaultAccountName}
            refreshing={refreshing}
            onRefresh={runRefresh}
          />
        ) : AsyncResult.isFailure(result) ? (
          <div className="rounded-xl border border-border bg-popover p-4 text-center">
            <p className="text-xs text-destructive">
              {m.usage_failed({ message: errorMessage(result.cause) })}
            </p>
            <Button variant="outline" size="xs" className="mt-2.5" onClick={() => reload()}>
              {m.usage_retry()}
            </Button>
          </div>
        ) : (
          <UsageLoadingCards />
        )}
      </div>
    </>
  )
}

function UsageCardList({
  entries,
  profiles,
  defaultAccountNames,
  refreshing,
  onRefresh,
}: {
  entries: ReadonlyArray<AccountLimits>
  profiles: ReadonlyArray<AgentProfile>
  defaultAccountNames: Partial<Record<ProviderId, string | null>>
  refreshing: string | null
  onRefresh: (target: RefreshTarget) => Promise<void>
}) {
  const groups = groupAccountLimits({
    entries,
    profiles,
    defaultAccountNames,
    defaultLabel: m.account_default(),
  })
  if (groups.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-popover px-4 py-6 text-center">
        <p className="text-sm font-medium text-foreground">{m.usage_empty()}</p>
        <p className="mt-1 text-xs text-muted-foreground">{m.usage_empty_hint()}</p>
      </div>
    )
  }
  return (
    <div className="space-y-2.5">
      {groups.map((group) => (
        <UsageProviderCard
          key={group.provider}
          group={group}
          refreshing={refreshing}
          onRefresh={onRefresh}
        />
      ))}
    </div>
  )
}

function UsageProviderCard({
  group,
  refreshing,
  onRefresh,
}: {
  group: UsageProviderGroup
  refreshing: string | null
  onRefresh: (target: RefreshTarget) => Promise<void>
}) {
  const now = useNow()
  const locale = getLocale()
  const baseLabel = providerLabel[group.provider]()
  const single = group.accounts.length === 1 ? group.accounts[0] : undefined
  const inlineAccount = single !== undefined && !single.showAccountName
  const providerKey = refreshKeyOf({ provider: group.provider })
  const singleKey =
    single !== undefined ? refreshKeyOf({ provider: group.provider, accountId: single.accountId }) : undefined
  const headerSpinning = refreshing === "all" || refreshing === providerKey || (inlineAccount && refreshing === singleKey)
  const headerTarget: RefreshTarget = inlineAccount
    ? { provider: group.provider, accountId: single.accountId }
    : { provider: group.provider }

  return (
    <section
      aria-label={baseLabel}
      className="rounded-xl border border-border bg-popover px-3.5 py-3 shadow-2xs"
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ProviderIcon provider={group.provider} className="size-4 shrink-0" />
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-sm leading-5 font-semibold text-foreground" title={baseLabel}>
              {baseLabel}
            </span>
            {inlineAccount && single.limits.plan !== undefined && (
              <span className="shrink-0 truncate text-xs leading-5 font-medium text-muted-foreground">
                {single.limits.plan}
              </span>
            )}
          </div>
        </div>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.usage_refresh_provider({ provider: baseLabel })}
                disabled={refreshing !== null}
                action={() => onRefresh(headerTarget)}
                className="text-muted-foreground hover:text-foreground"
              >
                <RefreshIcon
                  aria-hidden
                  className={cn(headerSpinning && "animate-spin motion-reduce:animate-none")}
                />
              </Button>
            }
          />
          <TooltipContent side="left">{m.usage_refresh_provider({ provider: baseLabel })}</TooltipContent>
        </Tooltip>
      </div>
      {inlineAccount ? (
        <div className="space-y-2">
          {single.limits.windows.map((window, index) => (
            <UsageWindowRow
              key={`${window.window.kind}-${index}`}
              window={window}
              now={now}
              locale={locale}
            />
          ))}
        </div>
      ) : (
        <div className="divide-y divide-border">
          {group.accounts.map((account) => (
            <UsageAccountSection
              key={account.accountId ?? "default"}
              provider={group.provider}
              providerName={baseLabel}
              account={account}
              now={now}
              locale={locale}
              refreshing={refreshing}
              onRefresh={onRefresh}
            />
          ))}
        </div>
      )}
    </section>
  )
}

function UsageAccountSection({
  provider,
  providerName,
  account,
  now,
  locale,
  refreshing,
  onRefresh,
}: {
  provider: ProviderId
  providerName: string
  account: UsageAccountEntry
  now: number
  locale: string
  refreshing: string | null
  onRefresh: (target: RefreshTarget) => Promise<void>
}) {
  const providerKey = refreshKeyOf({ provider })
  const accountKey = refreshKeyOf({ provider, accountId: account.accountId })
  const spinning = refreshing === "all" || refreshing === providerKey || refreshing === accountKey
  const refreshLabel = m.usage_refresh_provider({ provider: `${providerName} · ${account.accountName}` })

  return (
    <div className="py-2 first:pt-0 last:pb-0">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-xs leading-5 font-semibold text-foreground" title={account.accountName}>
            {account.accountName}
          </span>
          {account.limits.plan !== undefined && (
            <span className="shrink-0 truncate text-xs leading-5 font-medium text-muted-foreground">
              {account.limits.plan}
            </span>
          )}
        </div>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={refreshLabel}
                disabled={refreshing !== null}
                action={() => onRefresh({ provider, accountId: account.accountId })}
                className="text-muted-foreground hover:text-foreground"
              >
                <RefreshIcon
                  aria-hidden
                  className={cn(spinning && "animate-spin motion-reduce:animate-none")}
                />
              </Button>
            }
          />
          <TooltipContent side="left">{refreshLabel}</TooltipContent>
        </Tooltip>
      </div>
      <div className="space-y-2">
        {account.limits.windows.map((window, index) => (
          <UsageWindowRow
            key={`${window.window.kind}-${index}`}
            window={window}
            now={now}
            locale={locale}
          />
        ))}
      </div>
    </div>
  )
}

function UsageWindowRow({ window, now, locale }: { window: LimitWindow; now: number; locale: string }) {
  const label = compactWindowLabel(window.window, locale)
  const remaining = remainingPercent(window)
  const tone = usageTone(remaining)
  const countdown = formatResetCountdown(window.resetsAt, now, locale)
  const exactReset =
    window.resetsAt !== null && Number.isFinite(Date.parse(window.resetsAt))
      ? new Intl.DateTimeFormat(locale, { weekday: "short", hour: "numeric", minute: "2-digit" }).format(
          Date.parse(window.resetsAt),
        )
      : undefined
  const ariaLabel =
    countdown !== null
      ? m.usage_window_aria_reset({ window: label, percent: String(remaining), duration: countdown })
      : m.usage_window_aria({ window: label, percent: String(remaining) })

  return (
    <div className="flex items-center gap-2.5 text-xs">
      <span className="min-w-0 flex-1 truncate text-foreground/85" title={label}>
        {label}
      </span>
      {countdown !== null && (
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums" title={exactReset}>
          {countdown}
        </span>
      )}
      <progress value={remaining} max={100} aria-label={ariaLabel} className="sr-only" />
      <div aria-hidden className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none",
            barToneClass[tone],
          )}
          style={{ width: `${remaining}%` }}
        />
      </div>
      <span className={cn("w-9 shrink-0 text-right font-medium tabular-nums", textToneClass[tone])}>
        {remaining}%
      </span>
    </div>
  )
}

function UsageLoadingCards() {
  return (
    <div className="space-y-2.5" aria-label={m.usage_loading()}>
      <span className="sr-only">{m.usage_loading()}</span>
      {[0, 1, 2].map((index) => (
        <div key={index} className="rounded-xl border border-border bg-popover px-3.5 py-3">
          <div className="mb-3 flex items-center justify-between gap-2">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="size-5 rounded-full" />
          </div>
          <div className="space-y-2.5">
            <Skeleton className="h-3.5 w-full" />
            <Skeleton className="h-3.5 w-full" />
          </div>
        </div>
      ))}
    </div>
  )
}
