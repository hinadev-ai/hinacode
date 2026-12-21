import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { useState } from "react"
import {
  type Device,
  type DeviceHolder,
  type DeviceHost,
  type DeviceLocale,
  type DevicePlatform,
  type Requirement,
  type SimulatorModel,
  threadDeviceId,
} from "../../../../shared/device.ts"
import type { Thread } from "../../../../shared/domain.ts"
import { errorMessage } from "../../../lib/errorMessage.ts"
import { formatRelativeTime } from "../../../lib/relativeTime.ts"
import { callPromise, deviceHostAtom, threadDevicesAtom } from "../../../lib/rpc.ts"
import { useNow } from "../../../lib/useNow.ts"
import { m } from "../../../paraglide/messages.js"
import { getLocale } from "../../../paraglide/runtime.js"
import { useDeviceTabs } from "../../../stores/deviceTabs.ts"
import { useLocale } from "../../../stores/locale.ts"
import { Badge } from "../../ui/badge.tsx"
import { Button } from "../../ui/button.tsx"
import {
  DropdownMenu,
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
} from "../../ui/dropdown-menu.tsx"
import { Input } from "../../ui/input.tsx"
import { SkeletonList } from "../../ui/skeleton.tsx"
import { IconAction, useVmAction } from "../TinyVmView.tsx"
import { DeleteDeviceDialog } from "./DeleteDeviceDialog.tsx"
import { DeviceChecklist } from "./DeviceChecklist.tsx"
import { lastValue, useDeviceHub } from "./deviceHub.ts"
import {
  ChevronDownIcon,
  CloseIcon,
  GlobeIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  StopCircleIcon,
  TrashIcon,
} from "@hinacode/icons"

const STALE_HOLDER_MS = 2 * 60 * 1000

const SIMULATOR_LOCALES: ReadonlyArray<DeviceLocale> = ["en-US", "ja-JP", "zh-TW", "zh-CN", "de-DE", "fr-FR", "es-ES"]

function localeDisplayName(code: DeviceLocale) {
  try {
    return new Intl.DisplayNames([getLocale()], { type: "language" }).of(code) ?? code
  } catch {
    return code
  }
}

const matchesQuery = (device: Device, needle: string) => {
  if (needle === "") return true
  return `${device.name} ${device.osVersion} ${device.platform}`.toLowerCase().includes(needle)
}

const stateOrder: Record<Device["state"], number> = { booted: 0, booting: 1, shutdown: 2 }

const byState = (a: Device, b: Device) => stateOrder[a.state] - stateOrder[b.state] || a.name.localeCompare(b.name)

const formatMemory = (bytes: number) =>
  new Intl.NumberFormat(getLocale(), { style: "unit", unit: "gigabyte", maximumFractionDigits: 1 }).format(
    bytes / 1024 ** 3,
  )

export function DeviceList({ thread }: { thread: Thread }) {
  const host = useAtomValue(deviceHostAtom(thread.id))
  const refresh = useAtomRefresh(deviceHostAtom(thread.id))
  const { pending, error, run } = useVmAction()
  const loaded = AsyncResult.isSuccess(host) ? host.value : null
  const iosReady = loaded?.ios.kind === "ready"
  const threadDevices = useAtomValue(threadDevicesAtom(thread.id))
  const attached = new Set(
    AsyncResult.isSuccess(threadDevices) ? threadDevices.value.map(threadDeviceId).filter((id) => id !== null) : [],
  )
  const select = (tab: string) => useDeviceTabs.getState().select(thread.id, tab)
  const attach = (device: Device) => {
    select(device.id)
    if (!attached.has(device.id)) run(() => callPromise("device.attach", { threadId: thread.id, deviceId: device.id }))
  }
  const [deleting, setDeleting] = useState<Device | null>(null)
  const [query, setQuery] = useState("")
  const remove = (device: Device) =>
    run(async () => {
      await callPromise("device.delete", { threadId: thread.id, deviceId: device.id })
      refresh()
    })
  const shutdown = (device: Device) =>
    run(async () => {
      await callPromise("device.shutdown", { threadId: thread.id, deviceId: device.id })
      refresh()
    })
  const create = (model: SimulatorModel, locale?: DeviceLocale) => {
    select("new")
    run(async () => {
      const created = await callPromise("device.create", {
        threadId: thread.id,
        model: { deviceType: model.deviceType, runtime: model.runtime },
        ...(locale !== undefined ? { locale } : {}),
      })
      const deviceId = threadDeviceId(created)
      if (deviceId && useDeviceTabs.getState().selected[thread.id] === "new") select(deviceId)
    })
  }
  const setUp = async (requirement: Requirement) => {
    await callPromise("devices.setup", { threadId: thread.id, requirement })
    refresh()
  }
  const release = (holder: DeviceHolder) =>
    run(async () => {
      await callPromise("devices.release", { threadId: thread.id, clientId: holder.clientId })
      refresh()
    })
  const hubOffline = useDeviceHub(thread.id)?.offline === true
  const lastHost = lastValue(host)
  const needle = query.trim().toLowerCase()
  const sections = (value: DeviceHost) => {
    if (needle !== "") {
      const matching = (["ios", "android"] as const).filter(
        (platform) =>
          value[platform].kind === "ready" &&
          value.devices.some((device) => device.platform === platform && matchesQuery(device, needle)),
      )
      if (matching.length === 0) {
        return <p className="px-3 py-6 text-center text-xs text-muted-foreground">{m.devices_search_empty()}</p>
      }
      return matching.map((platform) => (
        <PlatformSection
          key={platform}
          platform={platform}
          host={value}
          query={needle}
          threadId={thread.id}
          attached={attached}
          pending={pending}
          rechecking={host.waiting}
          onAttach={attach}
          onShutdown={shutdown}
          onDelete={setDeleting}
          onRelease={release}
          onSetup={setUp}
          onRecheck={refresh}
        />
      ))
    }
    return (["ios", "android"] as const).map((platform) => (
      <PlatformSection
        key={platform}
        platform={platform}
        host={value}
        query=""
        threadId={thread.id}
        attached={attached}
        pending={pending}
        rechecking={host.waiting}
        onAttach={attach}
        onShutdown={shutdown}
        onDelete={setDeleting}
        onRelease={release}
        onSetup={setUp}
        onRecheck={refresh}
      />
    ))
  }

  return (
    <div className="flex min-h-0 flex-1 scrollbar-gutter-stable flex-col overflow-y-auto">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        {!hubOffline && iosReady && loaded.models.length > 0 && (
          <NewSimulatorMenu models={loaded.models} disabled={pending} onCreate={create} />
        )}
        <div className="flex-1" />
        <IconAction icon={RefreshIcon} label={m.devices_refresh()} onClick={refresh} disabled={host.waiting} />
      </div>
      <div className="relative flex shrink-0 items-center border-b border-border px-3 py-1.5">
        <SearchIcon aria-hidden className="pointer-events-none absolute left-5 size-3.5 text-muted-foreground" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={m.devices_search_placeholder()}
          placeholder={m.devices_search_placeholder()}
          className="h-7 px-7 text-xs"
        />
        {query !== "" && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.devices_remove()}
            onClick={() => setQuery("")}
            className="absolute right-4"
          >
            <CloseIcon aria-hidden />
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="border-b border-border px-3 py-1.5 text-xs text-destructive">
          {error}
        </p>
      )}
      {hubOffline
        ? lastHost && sections(lastHost)
        : AsyncResult.builder(host)
            .onInitial(() => <SkeletonList label={m.devices_loading()} rows={3} rowClassName="h-10" className="p-3" />)
            .onSuccess(sections)
            .onError((cause) => (
              <div role="alert" className="flex flex-col items-start gap-2 p-3">
                <p className="text-xs text-destructive">{m.devices_list_failed({ message: errorMessage(cause) })}</p>
                <Button variant="outline" size="xs" disabled={host.waiting} onClick={refresh}>
                  {m.common_retry()}
                </Button>
              </div>
            ))
            .orElse(() => null)}
      <DeleteDeviceDialog
        device={
          deleting && { name: deleting.name, platform: deleting.platform, owned: deleting.ownerThreadId === thread.id }
        }
        onCancel={() => setDeleting(null)}
        onDelete={() => {
          if (deleting) remove(deleting)
          setDeleting(null)
        }}
      />
    </div>
  )
}

function NewSimulatorMenu({
  models,
  disabled,
  onCreate,
}: {
  models: ReadonlyArray<SimulatorModel>
  disabled: boolean
  onCreate: (model: SimulatorModel, locale?: DeviceLocale) => void
}) {
  const [locale, setLocale] = useState<"" | DeviceLocale>("")
  const families = Map.groupBy(models, (model) => model.family)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button size="sm" disabled={disabled}>
            <PlusIcon aria-hidden />
            {m.devices_new_simulator()}
            <ChevronDownIcon aria-hidden />
          </Button>
        }
      />
      <DropdownMenuContent className="w-72">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <GlobeIcon aria-hidden />
            <span className="min-w-0 flex-1 truncate">{m.devices_locale_label()}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {locale === "" ? m.devices_locale_default() : locale}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-56">
            <DropdownMenuRadioGroup
              value={locale}
              onValueChange={(value) => setLocale(value === "" ? "" : (value as DeviceLocale))}
            >
              <DropdownMenuRadioItem value="">{m.devices_locale_default()}</DropdownMenuRadioItem>
              {SIMULATOR_LOCALES.map((code) => (
                <DropdownMenuRadioItem key={code} value={code}>
                  <span className="min-w-0 flex-1 truncate">{localeDisplayName(code)}</span>
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground">{code}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        {[...families].map(([family, members]) => (
          <DropdownMenuGroup key={family}>
            {family && <DropdownMenuLabel>{family}</DropdownMenuLabel>}
            {members.map((model) => (
              <DropdownMenuItem
                key={`${model.deviceType} ${model.runtime}`}
                onClick={() => onCreate(model, locale === "" ? undefined : locale)}
              >
                <span className="min-w-0 flex-1 truncate">{model.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {m.devices_model_os({ version: model.osVersion })}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface PlatformSectionProps {
  readonly platform: DevicePlatform
  readonly host: DeviceHost
  readonly query: string
  readonly threadId: string
  readonly attached: ReadonlySet<string>
  readonly pending: boolean
  readonly rechecking: boolean
  readonly onAttach: (device: Device) => void
  readonly onShutdown: (device: Device) => void
  readonly onDelete: (device: Device) => void
  readonly onRelease: (holder: DeviceHolder) => void
  readonly onSetup: (requirement: Requirement) => Promise<void>
  readonly onRecheck: () => void
}

function PlatformSection({
  platform,
  host,
  query,
  threadId,
  attached,
  pending,
  rechecking,
  onAttach,
  onShutdown,
  onDelete,
  onRelease,
  onSetup,
  onRecheck,
}: PlatformSectionProps) {
  const listable = host[platform].kind === "ready"
  const devices = host.devices
    .filter((device) => device.platform === platform && matchesQuery(device, query))
    .toSorted(byState)
  const running = devices.filter((device) => device.state !== "shutdown")
  const shutdown = devices.filter((device) => device.state === "shutdown")
  const [showShutdown, setShowShutdown] = useState(false)
  const shown = query !== "" || showShutdown || running.length === 0 ? devices : running
  const titleId = `devices-${platform}-${threadId}`

  return (
    <section aria-labelledby={titleId} className="flex flex-col border-b border-border py-2">
      <h3 id={titleId} className="px-3 py-1 text-xs font-medium text-muted-foreground">
        {platform === "ios" ? m.devices_ios() : m.devices_android()}
      </h3>
      {query === "" && (
        <DeviceChecklist
          checks={host.checks}
          platform={platform}
          rechecking={rechecking}
          onSetup={onSetup}
          onRecheck={onRecheck}
        />
      )}
      {!listable ? null : devices.length === 0 ? (
        <p className="px-3 py-1 text-xs text-pretty text-muted-foreground">
          {platform === "ios" ? m.devices_ios_empty() : m.devices_android_empty()}
        </p>
      ) : (
        <>
          <ul className="flex flex-col">
            {shown.map((device) => (
              <DeviceRow
                key={device.id}
                device={device}
                threadId={threadId}
                attached={attached.has(device.id)}
                pending={pending}
                onAttach={() => onAttach(device)}
                onShutdown={() => onShutdown(device)}
                onDelete={() => onDelete(device)}
                onRelease={onRelease}
              />
            ))}
          </ul>
          {query === "" && running.length > 0 && shutdown.length > 0 && (
            <Button
              variant="ghost"
              size="xs"
              className="mx-2 self-start text-muted-foreground"
              aria-expanded={showShutdown}
              onClick={() => setShowShutdown((open) => !open)}
            >
              {showShutdown ? m.devices_hide_shutdown() : m.devices_show_shutdown({ count: shutdown.length })}
            </Button>
          )}
        </>
      )}
    </section>
  )
}

const stateLabel: Record<Device["state"], () => string> = {
  booted: m.devices_state_booted,
  booting: m.devices_state_booting,
  shutdown: m.devices_state_shutdown,
}

interface DeviceRowProps {
  readonly device: Device
  readonly threadId: string
  readonly attached: boolean
  readonly pending: boolean
  readonly onAttach: () => void
  readonly onShutdown: () => void
  readonly onDelete: () => void
  readonly onRelease: (holder: DeviceHolder) => void
}

function DeviceRow({ device, threadId, attached, pending, onAttach, onShutdown, onDelete, onRelease }: DeviceRowProps) {
  const anotherThreads = device.ownerThreadId !== null && device.ownerThreadId !== threadId
  return (
    <li className="flex flex-col gap-1 px-3 py-1.5">
      <div className="flex items-center gap-3">
        <DeviceSummary device={device} threadId={threadId} />
        <Button
          variant="outline"
          size="xs"
          disabled={pending || anotherThreads}
          title={anotherThreads ? m.devices_owned_elsewhere() : undefined}
          aria-label={
            attached ? m.devices_show_label({ name: device.name }) : m.devices_attach_label({ name: device.name })
          }
          onClick={onAttach}
        >
          {attached ? m.devices_show() : m.devices_attach()}
        </Button>
        {device.state !== "shutdown" && (
          <IconAction
            icon={StopCircleIcon}
            label={m.devices_shutdown_label({ name: device.name })}
            onClick={onShutdown}
            disabled={pending || anotherThreads}
          />
        )}
        <IconAction
          icon={TrashIcon}
          label={m.devices_delete_tab({ name: device.name })}
          onClick={onDelete}
          disabled={pending || anotherThreads}
        />
      </div>
      {device.holders.map((holder) => (
        <HolderLine key={holder.threadId} holder={holder} pending={pending} onRelease={() => onRelease(holder)} />
      ))}
    </li>
  )
}

function HolderLine({ holder, pending, onRelease }: { holder: DeviceHolder; pending: boolean; onRelease: () => void }) {
  const now = useNow()
  const locale = useLocale((state) => state.locale)
  const stale = now - holder.seenAt > STALE_HOLDER_MS
  const inUse = holder.threadTitle
    ? m.devices_in_use_by({ client: holder.client, thread: holder.threadTitle })
    : m.devices_in_use_by_client({ client: holder.client })
  return (
    <div className="flex min-w-0 flex-col text-xs text-muted-foreground">
      <span className="truncate" title={inUse}>
        {inUse}
      </span>
      {stale && (
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate">
            {m.devices_last_seen({ time: formatRelativeTime(new Date(holder.seenAt).toISOString(), now, locale) })}
          </span>
          <Button
            variant="outline"
            size="xs"
            className="shrink-0"
            disabled={pending}
            aria-label={m.devices_release_label({ client: holder.client })}
            onClick={onRelease}
          >
            {m.devices_release()}
          </Button>
        </div>
      )}
    </div>
  )
}

function DeviceSummary({ device, threadId }: { device: Device; threadId: string }) {
  const { slim } = device
  const fullySlim = slim !== null && slim.total > 0 && slim.disabled === slim.total
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-sm" title={device.name}>
          {device.name}
        </span>
        {fullySlim && (
          <Badge variant="secondary" title={m.devices_slim_tooltip({ count: slim.disabled })}>
            {m.devices_slim()}
          </Badge>
        )}
        {device.ownerThreadId !== null && (
          <Badge variant="outline">
            {device.ownerThreadId === threadId ? m.devices_this_thread() : m.devices_another_thread()}
          </Badge>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <span className="truncate">{device.osVersion}</span>
        <span className="flex shrink-0 items-center gap-1">
          <span
            aria-hidden
            className={cn(
              "size-1.5 rounded-full",
              device.state === "booted" && "bg-success",
              device.state === "booting" && "border border-success",
              device.state === "shutdown" && "border border-muted-foreground",
            )}
          />
          {stateLabel[device.state]()}
        </span>
        {device.memoryBytes !== null && <span className="shrink-0">{formatMemory(device.memoryBytes)}</span>}
      </div>
    </div>
  )
}
