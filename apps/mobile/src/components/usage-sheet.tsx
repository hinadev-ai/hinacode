import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type { AccountLimits, AgentProfile, ProviderId } from "@shared/agent.ts"
import type { LimitWindow } from "@shared/limits.ts"
import {
  compactWindowLabel,
  formatResetCountdown,
  remainingPercent,
  sortAccountLimits,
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
const noLimitsAtom = Atom.make(Effect.succeed<readonly AccountLimits[]>([]))
const noAccountsAtom = Atom.make(Effect.succeed<readonly AgentProfile[]>([]))

const entryKey = (provider: ProviderId, accountId: string | null) => `${provider}:${accountId ?? ""}`

const providerNames: Record<ProviderId, string> = {
  claude: copy("mobile_provider_claude"),
  codex: copy("mobile_provider_codex"),
  muse: copy("mobile_provider_muse"),
  opencode: copy("mobile_provider_opencode"),
  magpie: copy("mobile_provider_magpie"),
  pi: copy("mobile_provider_pi"),
  antigravity: copy("mobile_provider_antigravity"),
  sakana: copy("mobile_provider_sakana"),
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
  const servers = useConnection((state) => state.servers)
  const [chosen, setChosen] = useState<string | null>(initialServerId ?? null)
  const server =
    servers.find((entry) => entry.id === (chosen ?? initialServerId)) ??
    servers.find((entry) => entry.status === "connected") ??
    servers[0]

  if (!open) return null
  return (
    <UsageSheetContent
      key={server?.id ?? "none"}
      open={open}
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
  open,
  onClose,
  serverId,
  serverStatus,
  serverPicker,
}: {
  open: boolean
  onClose: () => void
  serverId: string | undefined
  serverStatus: ConnectionStatus | undefined
  serverPicker?: React.ReactNode
}) {
  const theme = useTheme()
  const connected = serverId !== undefined && serverStatus === "connected"
  const atom = connected ? limitsAtom(undefined, serverId) : noLimitsAtom
  const accountsQuery = connected ? accountsAtom(undefined, serverId) : noAccountsAtom
  const result = useAtomValue(atom)
  const reload = useAtomRefresh(atom)
  const profiles = Option.getOrElse(
    AsyncResult.value(useAtomValue(accountsQuery)),
    (): readonly AgentProfile[] => [],
  )
  const loaded = asLoaded(result)

  const [fresh, setFresh] = useState<{
    readonly over: readonly AccountLimits[] | undefined
    readonly value: readonly AccountLimits[]
  } | null>(null)
  const [refreshing, setRefreshing] = useState<string | null>(null)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  const loadedValue = loaded !== null && "value" in loaded ? loaded.value : undefined
  const entries = fresh !== null && fresh.over === loadedValue ? fresh.value : loadedValue

  const runRefresh = (target?: { readonly provider: ProviderId; readonly accountId: string | null }) => {
    if (!connected || refreshing !== null) return
    const key = target === undefined ? "all" : entryKey(target.provider, target.accountId)
    setRefreshing(key)
    setRefreshError(null)
    void call("limits.refresh", target ?? {}, { server: serverId })
      .then((next) => {
        setFresh({ over: loadedValue, value: next })
        reload()
      })
      .catch((cause) => {
        setRefreshError(errorText(cause))
      })
      .finally(() => {
        setRefreshing((current) => (current === key ? null : current))
      })
  }

  const leading = (
    <View style={styles.leadingSlot}>
      {refreshing === "all" ? (
        <View style={[styles.refreshButton, sheetStyles.round, { backgroundColor: theme.card, borderColor: theme.border }]}>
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
    <Sheet title={copy("usage_title")} open={open} onClose={onClose} leading={leading} header={serverPicker} action={doneButton}>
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
          now={now}
          refreshing={refreshing}
          onRefreshProvider={(provider, accountId) => runRefresh({ provider, accountId })}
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
  now,
  refreshing,
  onRefreshProvider,
}: {
  entries: readonly AccountLimits[]
  profiles: readonly AgentProfile[]
  now: number
  refreshing: string | null
  onRefreshProvider: (provider: ProviderId, accountId: string | null) => void
}) {
  const theme = useTheme()
  const visible = sortAccountLimits(entries)
  if (visible.length === 0) {
    return (
      <View style={[styles.stateCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
        <Text style={[styles.emptyTitle, { color: theme.text }]}>{copy("usage_empty")}</Text>
        <Text style={[styles.mutedText, { color: theme.textMuted }]}>{copy("usage_empty_hint")}</Text>
      </View>
    )
  }

  const accountNames = new Map(profiles.map((profile) => [profile.id, profile.name]))
  return (
    <View style={styles.cards}>
      {visible.map((entry) => {
        const key = entryKey(entry.provider, entry.accountId)
        const accountName = entry.accountId !== null ? accountNames.get(entry.accountId) : undefined
        const title =
          accountName !== undefined ? `${providerNames[entry.provider]} · ${accountName}` : providerNames[entry.provider]
        const plan = entry.limits?.plan
        const windows = entry.limits?.windows ?? []
        const cardSpinning = refreshing === "all" || refreshing === key

        return (
          <View
            key={key}
            style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}
          >
            <View style={styles.cardHeader}>
              <View style={styles.cardTitleGroup}>
                <ProviderMark provider={entry.provider} size={18} />
                <Text numberOfLines={1} style={[styles.providerTitle, { color: theme.text }]}>
                  {title}
                </Text>
                {plan !== undefined && (
                  <Text numberOfLines={1} style={[styles.planLabel, { color: theme.textMuted }]}>
                    {plan}
                  </Text>
                )}
              </View>
              {cardSpinning ? (
                <View style={styles.cardRefreshSlot}>
                  <Spinner color={theme.textMuted} size={15} />
                </View>
              ) : (
                <Pressable
                  testID={`usage-refresh-${key}`}
                  accessibilityRole="button"
                  accessibilityLabel={copy("usage_refresh_provider", { provider: title })}
                  disabled={refreshing !== null}
                  hitSlop={10}
                  onPress={() => onRefreshProvider(entry.provider, entry.accountId)}
                  style={({ pressed }) => [styles.cardRefreshSlot, pressed && { opacity: 0.55 }]}
                >
                  <Icon name="Refresh" size={16} color={theme.textMuted} />
                </Pressable>
              )}
            </View>
            <View style={styles.rows}>
              {windows.map((window, index) => (
                <UsageRow key={`${window.window.kind}-${index}`} window={window} now={now} />
              ))}
            </View>
          </View>
        )
      })}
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
  providerTitle: {
    fontSize: 16,
    fontWeight: "600",
    flexShrink: 1,
  },
  planLabel: {
    fontSize: 13,
    fontWeight: "500",
    flexShrink: 0,
  },
  cardRefreshSlot: {
    width: 28,
    height: 28,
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
