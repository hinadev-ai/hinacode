import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type { AccountLimits, AgentProfile, ProviderId } from "@shared/agent.ts"
import { defaultSettings, type Settings } from "@shared/domain.ts"
import type { LimitWindow } from "@shared/limits.ts"
import {
  compactWindowLabel,
  formatResetCountdown,
  groupAccountLimits,
  remainingPercent,
  type UsageAccountEntry,
  type UsageProviderGroup,
  type UsageTone,
  usageTone,
} from "@shared/planLimits.ts"
import { Effect, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useEffect, useState } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { Reveal, Spinner } from "@/components/motion"
import { ServerSelect } from "@/components/server-select"
import { Sheet, sheetStyles } from "@/components/sheet"
import { Button, IconButton, Notice, ProviderMark } from "@/components/ui"
import { HIT, type Palette, radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { call, type ConnectionStatus, useConnection } from "@/lib/connection"
import { copy, locale } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { asLoaded, rpcFamily } from "@/lib/remote"

const limitsAtom = rpcFamily("limits.list")
const accountsAtom = rpcFamily("accounts.list")
const settingsAtom = rpcFamily("settings.get")
const noLimitsAtom = Atom.make(Effect.succeed<readonly AccountLimits[]>([]))
const noAccountsAtom = Atom.make(Effect.succeed<readonly AgentProfile[]>([]))
const noSettingsAtom = Atom.make(Effect.succeed<Settings>(defaultSettings))

interface RefreshTarget {
  readonly provider: ProviderId
  readonly accountId?: string | null
}

interface RefreshState {
  readonly serverId: string | undefined
  readonly fresh: {
    readonly over: readonly AccountLimits[] | undefined
    readonly value: readonly AccountLimits[]
  } | null
  readonly refreshing: string | null
  readonly error: string | null
}

const notRefreshed: RefreshState = { serverId: undefined, fresh: null, refreshing: null, error: null }

const refreshKeyOf = (target?: RefreshTarget) => {
  if (target === undefined) return "all"
  if (target.accountId === undefined) return `provider:${target.provider}`
  return `account:${target.provider}:${target.accountId ?? ""}`
}

const providerNames: Record<ProviderId, string> = {
  claude: copy("mobile_provider_claude"),
  codex: copy("mobile_provider_codex"),
  muse: copy("mobile_provider_muse"),
  opencode: copy("mobile_provider_opencode"),
  magpie: copy("mobile_provider_magpie"),
  pi: copy("mobile_provider_pi"),
  antigravity: copy("mobile_provider_antigravity"),
  sakana: copy("mobile_provider_sakana"),
  grok: copy("mobile_provider_grok"),
}

const barColorFor = (theme: Palette, tone: UsageTone) => {
  switch (tone) {
    case "healthy":
      return theme.running
    case "attention":
      return theme.attention
    case "danger":
      return theme.danger
  }
}

const percentColorFor = (theme: Palette, tone: UsageTone) => {
  switch (tone) {
    case "healthy":
      return theme.text
    case "attention":
      return theme.attention
    case "danger":
      return theme.danger
  }
}

const offlineLabel = (status: ConnectionStatus | undefined): string => {
  switch (status) {
    case "connecting":
      return copy("mobile_connection_connecting")
    case "approval":
      return copy("mobile_connection_approval")
    case "unauthorized":
      return copy("mobile_connection_unauthorized")
    case "offline":
      return copy("mobile_connection_offline")
    case "connected":
    case undefined:
      return copy("mobile_connection_no_server")
  }
}

export function UsageSheet({
  open,
  onClose,
  initialServerId,
}: {
  open: boolean
  onClose: () => void
  initialServerId?: string
}) {
  return open ? <OpenUsageSheet onClose={onClose} initialServerId={initialServerId} /> : null
}

function OpenUsageSheet({ onClose, initialServerId }: { onClose: () => void; initialServerId?: string }) {
  const servers = useConnection((state) => state.servers)
  const [chosen, setChosen] = useState<string | null>(initialServerId ?? null)
  const server =
    servers.find((entry) => entry.id === chosen) ??
    servers.find((entry) => entry.status === "connected") ??
    servers[0]

  return (
    <UsageSheetContent
      onClose={onClose}
      serverId={server?.id}
      serverStatus={server?.status}
      serverPicker={
        servers.length > 1 && server !== undefined ? (
          <View style={styles.serverPicker}>
            <ServerSelect
              testID="usage-server"
              label={copy("mobile_settings_server_settings")}
              servers={servers}
              value={server}
              onChange={setChosen}
            />
          </View>
        ) : undefined
      }
    />
  )
}

function UsageSheetContent({
  onClose,
  serverId,
  serverStatus,
  serverPicker,
}: {
  onClose: () => void
  serverId: string | undefined
  serverStatus: ConnectionStatus | undefined
  serverPicker?: React.ReactNode
}) {
  const theme = useTheme()
  const connected = serverId !== undefined && serverStatus === "connected"
  const atom = connected ? limitsAtom(undefined, serverId) : noLimitsAtom
  const accountsQuery = connected ? accountsAtom(undefined, serverId) : noAccountsAtom
  const settingsQuery = connected ? settingsAtom(undefined, serverId) : noSettingsAtom
  const result = useAtomValue(atom)
  const reload = useAtomRefresh(atom)
  const profiles = Option.getOrElse(
    AsyncResult.value(useAtomValue(accountsQuery)),
    (): readonly AgentProfile[] => [],
  )
  const settings = Option.getOrElse(AsyncResult.value(useAtomValue(settingsQuery)), () => defaultSettings)
  const loaded = asLoaded(result)

  // FIXME: iOS drops a Modal presented while another is dismissing, so a key per server would close the sheet. The refresh state names its server instead.
  const [refresh, setRefresh] = useState<RefreshState>(notRefreshed)
  const { fresh, refreshing, error: refreshError } = refresh.serverId === serverId ? refresh : notRefreshed
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  const loadedValue = loaded !== null && "value" in loaded ? loaded.value : undefined
  const entries = fresh !== null && fresh.over === loadedValue ? fresh.value : loadedValue

  const runRefresh = (target?: RefreshTarget) => {
    if (!connected || refreshing !== null) return
    const started: RefreshState = { serverId, fresh, refreshing: refreshKeyOf(target), error: null }
    setRefresh(started)
    const settle = (change: Partial<RefreshState>) =>
      setRefresh((current) => (current === started ? { ...started, refreshing: null, ...change } : current))
    const payload =
      target === undefined
        ? {}
        : target.accountId === undefined
          ? { provider: target.provider }
          : { provider: target.provider, accountId: target.accountId }
    void call("limits.refresh", payload, { server: serverId })
      .then((next) => {
        settle({ fresh: { over: loadedValue, value: next } })
        reload()
      })
      .catch((cause) => settle({ error: errorText(cause) }))
  }

  const leading = (
    <View style={styles.leadingSlot}>
      {refreshing === "all" ? (
        <View
          style={[
            styles.refreshButton,
            sheetStyles.round,
            { backgroundColor: theme.card, borderColor: theme.border },
          ]}
        >
          <Spinner color={theme.text} size={18} />
        </View>
      ) : (
        <IconButton
          testID="usage-refresh-all"
          icon="Refresh"
          accessibilityLabel={copy("usage_refresh_all")}
          disabled={!connected || refreshing !== null}
          onPress={() => runRefresh()}
          style={[
            styles.refreshButton,
            sheetStyles.round,
            { backgroundColor: theme.card, borderColor: theme.border },
          ]}
        />
      )}
    </View>
  )

  const doneButton = (
    <View style={styles.trailingSlot}>
      <Pressable
        testID="usage-done"
        accessibilityRole="button"
        accessibilityLabel={copy("usage_done")}
        onPress={onClose}
        style={({ pressed }) => [
          styles.donePill,
          sheetStyles.round,
          { backgroundColor: theme.card, borderColor: theme.border },
          pressed && { backgroundColor: theme.sheetRaised },
        ]}
      >
        <Text style={[styles.doneLabel, { color: theme.text }]}>{copy("usage_done")}</Text>
      </Pressable>
    </View>
  )

  return (
    <Sheet
      title={copy("usage_title")}
      open
      onClose={onClose}
      leading={leading}
      header={serverPicker}
      action={doneButton}
    >
      {refreshError !== null && (
        <Notice tone="danger" text={copy("usage_failed", { message: refreshError })} />
      )}
      {!connected ? (
        <View style={[styles.stateCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <Text style={[styles.mutedText, { color: theme.textMuted }]}>{offlineLabel(serverStatus)}</Text>
        </View>
      ) : entries !== undefined ? (
        <UsageCards
          entries={entries}
          profiles={profiles}
          defaultAccountNames={settings.defaultAccountName}
          now={now}
          refreshing={refreshing}
          onRefresh={runRefresh}
        />
      ) : loaded !== null && "error" in loaded ? (
        <View style={[styles.stateCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <Text style={[styles.errorText, { color: theme.danger }]}>
            {copy("usage_failed", { message: loaded.error })}
          </Text>
          <Button testID="usage-retry" label={copy("usage_retry")} onPress={reload} />
        </View>
      ) : (
        <Reveal style={[styles.stateCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <Spinner color={theme.textMuted} size={20} />
          <Text style={[styles.mutedText, { color: theme.textMuted }]}>{copy("usage_loading")}</Text>
        </Reveal>
      )}
    </Sheet>
  )
}

function UsageCards({
  entries,
  profiles,
  defaultAccountNames,
  now,
  refreshing,
  onRefresh,
}: {
  entries: readonly AccountLimits[]
  profiles: readonly AgentProfile[]
  defaultAccountNames: Partial<Record<ProviderId, string | null>>
  now: number
  refreshing: string | null
  onRefresh: (target: RefreshTarget) => void
}) {
  const theme = useTheme()
  const groups = groupAccountLimits({
    entries,
    profiles,
    defaultAccountNames,
    defaultLabel: copy("mobile_thread_account_default"),
  })
  if (groups.length === 0) {
    return (
      <View style={[styles.stateCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
        <Text style={[styles.emptyTitle, { color: theme.text }]}>{copy("usage_empty")}</Text>
        <Text style={[styles.mutedText, { color: theme.textMuted }]}>{copy("usage_empty_hint")}</Text>
      </View>
    )
  }

  return (
    <View style={styles.cards}>
      {groups.map((group) => (
        <UsageProviderCard
          key={group.provider}
          group={group}
          now={now}
          refreshing={refreshing}
          onRefresh={onRefresh}
        />
      ))}
    </View>
  )
}

function UsageProviderCard({
  group,
  now,
  refreshing,
  onRefresh,
}: {
  group: UsageProviderGroup
  now: number
  refreshing: string | null
  onRefresh: (target: RefreshTarget) => void
}) {
  const theme = useTheme()
  const baseLabel = providerNames[group.provider]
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
    <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
      <View style={styles.cardHeader}>
        <View style={styles.cardTitleGroup}>
          <ProviderMark provider={group.provider} size={18} />
          <View style={styles.cardTitleText}>
            <Text numberOfLines={1} style={[styles.providerTitle, { color: theme.text }]}>
              {baseLabel}
            </Text>
            {inlineAccount && single.limits.plan !== undefined && (
              <Text numberOfLines={1} style={[styles.planLabel, { color: theme.textMuted }]}>
                {single.limits.plan}
              </Text>
            )}
          </View>
        </View>
        {headerSpinning ? (
          <View style={styles.cardRefreshSlot}>
            <Spinner color={theme.textMuted} size={15} />
          </View>
        ) : (
          <Pressable
            testID={`usage-refresh-${group.provider}`}
            accessibilityRole="button"
            accessibilityLabel={copy("usage_refresh_provider", { provider: baseLabel })}
            disabled={refreshing !== null}
            hitSlop={10}
            onPress={() => onRefresh(headerTarget)}
            style={({ pressed }) => [styles.cardRefreshSlot, pressed && { opacity: 0.55 }]}
          >
            <Icon name="Refresh" size={16} color={theme.textMuted} />
          </Pressable>
        )}
      </View>
      {inlineAccount ? (
        <View style={styles.rows}>
          {single.limits.windows.map((window, index) => (
            <UsageRow key={`${window.window.kind}-${index}`} window={window} now={now} />
          ))}
        </View>
      ) : (
        <View>
          {group.accounts.map((account, index) => (
            <UsageAccountSection
              key={account.accountId ?? "default"}
              provider={group.provider}
              providerName={baseLabel}
              account={account}
              first={index === 0}
              now={now}
              refreshing={refreshing}
              onRefresh={onRefresh}
            />
          ))}
        </View>
      )}
    </View>
  )
}

function UsageAccountSection({
  provider,
  providerName,
  account,
  first,
  now,
  refreshing,
  onRefresh,
}: {
  provider: ProviderId
  providerName: string
  account: UsageAccountEntry
  first: boolean
  now: number
  refreshing: string | null
  onRefresh: (target: RefreshTarget) => void
}) {
  const theme = useTheme()
  const providerKey = refreshKeyOf({ provider })
  const accountKey = refreshKeyOf({ provider, accountId: account.accountId })
  const spinning = refreshing === "all" || refreshing === providerKey || refreshing === accountKey
  const refreshLabel = copy("usage_refresh_provider", { provider: `${providerName} · ${account.accountName}` })

  return (
    <View
      style={[
        styles.accountSection,
        !first && [styles.accountSectionDivider, { borderTopColor: theme.border }],
      ]}
    >
      <View style={styles.accountHeader}>
        <View style={styles.accountHeaderText}>
          <Text numberOfLines={1} style={[styles.accountTitle, { color: theme.text }]}>
            {account.accountName}
          </Text>
          {account.limits.plan !== undefined && (
            <Text numberOfLines={1} style={[styles.planLabel, { color: theme.textMuted }]}>
              {account.limits.plan}
            </Text>
          )}
        </View>
        {spinning ? (
          <View style={styles.accountRefreshSlot}>
            <Spinner color={theme.textMuted} size={14} />
          </View>
        ) : (
          <Pressable
            testID={`usage-refresh-${provider}-${account.accountId ?? "default"}`}
            accessibilityRole="button"
            accessibilityLabel={refreshLabel}
            disabled={refreshing !== null}
            hitSlop={10}
            onPress={() => onRefresh({ provider, accountId: account.accountId })}
            style={({ pressed }) => [styles.accountRefreshSlot, pressed && { opacity: 0.55 }]}
          >
            <Icon name="Refresh" size={14} color={theme.textMuted} />
          </Pressable>
        )}
      </View>
      <View style={styles.rows}>
        {account.limits.windows.map((window, index) => (
          <UsageRow key={`${window.window.kind}-${index}`} window={window} now={now} />
        ))}
      </View>
    </View>
  )
}

function UsageRow({ window, now }: { window: LimitWindow; now: number }) {
  const theme = useTheme()
  const label = compactWindowLabel(window.window, locale)
  const remaining = remainingPercent(window)
  const tone = usageTone(remaining)
  const countdown = formatResetCountdown(window.resetsAt, now, locale)
  const ariaLabel =
    countdown !== null
      ? copy("usage_window_aria_reset", { window: label, percent: String(remaining), duration: countdown })
      : copy("usage_window_aria", { window: label, percent: String(remaining) })

  return (
    <View style={styles.row}>
      <Text numberOfLines={1} style={[styles.windowLabel, { color: theme.textResting }]}>
        {label}
      </Text>
      {countdown !== null && (
        <Text style={[styles.countdown, { color: theme.textMuted }]}>{countdown}</Text>
      )}
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={ariaLabel}
        accessibilityValue={{ min: 0, max: 100, now: remaining }}
        style={[styles.track, { backgroundColor: theme.surface }]}
      >
        <View
          style={[
            styles.fill,
            { width: `${remaining}%`, backgroundColor: barColorFor(theme, tone) },
          ]}
        />
      </View>
      <Text style={[styles.percent, { color: percentColorFor(theme, tone) }]}>{remaining}%</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  serverPicker: { paddingHorizontal: 4, paddingBottom: 4 },
  leadingSlot: { minWidth: 74, alignItems: "flex-start" },
  trailingSlot: { minWidth: 74, alignItems: "flex-end" },
  refreshButton: {
    width: HIT,
    height: HIT,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  donePill: {
    height: HIT,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  doneLabel: { fontSize: 16, fontWeight: "600" },
  cards: { gap: 14 },
  card: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    paddingVertical: 16,
    boxShadow: "0 1px 4px rgba(0, 0, 0, 0.04)",
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 14,
  },
  cardTitleGroup: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  cardTitleText: {
    flex: 1,
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
    minWidth: 0,
  },
  providerTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
    flexShrink: 1,
  },
  planLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
    flexShrink: 0,
  },
  cardRefreshSlot: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  accountSection: {
    paddingVertical: 10,
  },
  accountSectionDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  accountHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 10,
  },
  accountHeaderText: {
    flex: 1,
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
    minWidth: 0,
  },
  accountTitle: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    flexShrink: 1,
  },
  accountRefreshSlot: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  rows: { gap: 12 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  windowLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
  },
  countdown: {
    fontSize: 13,
    fontVariant: ["tabular-nums"],
  },
  track: {
    width: 72,
    height: 6,
    borderRadius: radius.full,
    overflow: "hidden",
  },
  fill: {
    height: "100%",
    borderRadius: radius.full,
  },
  percent: {
    minWidth: 44,
    textAlign: "right",
    fontSize: 15,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  stateCard: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 20,
    paddingVertical: 28,
    alignItems: "center",
    gap: 10,
  },
  emptyTitle: { fontSize: 15, fontWeight: "600", textAlign: "center" },
  mutedText: { fontSize: 14, textAlign: "center" },
  errorText: { fontSize: 14, textAlign: "center" },
})
