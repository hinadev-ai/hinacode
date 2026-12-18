import { ArrowUpRightIcon, CopyIcon, LinkIcon, PlayIcon, UploadIcon } from "@hinacode/icons"
import { Schema } from "effect"
import { type FormEvent, startTransition, useId, useState } from "react"
import { toast } from "sonner"
import { DeviceCommand, type DeviceId } from "../../../../shared/device.ts"
import { errorMessage } from "../../../lib/errorMessage.ts"
import { callPromise } from "../../../lib/rpc.ts"
import { m } from "../../../paraglide/messages.js"
import { Button } from "../../ui/button.tsx"
import { Input } from "../../ui/input.tsx"

const RECENT_LINKS_KEY = "hinacode.deviceRecentLinks"
const RECENT_APPS_KEY = "hinacode.deviceRecentApps"
const MAX_RECENT_ITEMS = 5
const MAX_CLIPBOARD_LENGTH = 10_000

const isCommand = Schema.is(DeviceCommand)

function loadRecent(key: string): ReadonlyArray<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "[]")
    return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string" && value !== "") : []
  } catch {
    return []
  }
}

function rememberRecent(key: string, current: ReadonlyArray<string>, value: string): ReadonlyArray<string> {
  const next = [value, ...current.filter((item) => item !== value)].slice(0, MAX_RECENT_ITEMS)
  try {
    localStorage.setItem(key, JSON.stringify(next))
  } catch {
    return next
  }
  return next
}

interface DeviceToolsDrawerProps {
  readonly threadId: string
  readonly deviceId: DeviceId
  readonly onOpenUrl: (url: string) => void
}

export function DeviceToolsDrawer({ threadId, deviceId, onOpenUrl }: DeviceToolsDrawerProps) {
  const [url, setUrl] = useState("")
  const [urlInvalid, setUrlInvalid] = useState(false)
  const [recentLinks, setRecentLinks] = useState<ReadonlyArray<string>>(() => loadRecent(RECENT_LINKS_KEY))
  const [app, setApp] = useState("")
  const [launching, setLaunching] = useState(false)
  const [recentApps, setRecentApps] = useState<ReadonlyArray<string>>(() => loadRecent(RECENT_APPS_KEY))
  const urlErrorId = useId()

  const openLink = (target: string) => {
    const trimmed = target.trim()
    if (!isCommand({ kind: "openUrl", url: trimmed })) {
      setUrlInvalid(true)
      return
    }
    setUrlInvalid(false)
    onOpenUrl(trimmed)
    setRecentLinks((previous) => rememberRecent(RECENT_LINKS_KEY, previous, trimmed))
  }

  const submitUrl = (event: FormEvent) => {
    event.preventDefault()
    openLink(url)
  }

  const launchApp = (target: string) => {
    const trimmed = target.trim()
    if (trimmed === "") return
    setLaunching(true)
    startTransition(async () => {
      try {
        await callPromise("device.launch", { threadId, device: deviceId, app: trimmed })
        setRecentApps((previous) => rememberRecent(RECENT_APPS_KEY, previous, trimmed))
        toast.success(m.devices_launch_app_sent({ app: trimmed }))
      } catch (cause) {
        toast.error(errorMessage(cause))
      } finally {
        setLaunching(false)
      }
    })
  }

  const submitApp = (event: FormEvent) => {
    event.preventDefault()
    launchApp(app)
  }

  const sendClipboard = async () => {
    try {
      const text = (await navigator.clipboard.readText()).slice(0, MAX_CLIPBOARD_LENGTH)
      await callPromise("device.clipboard", { threadId, device: deviceId, text })
      toast.success(m.devices_clipboard_sent())
    } catch (cause) {
      toast.error(errorMessage(cause))
    }
  }

  const readClipboard = async () => {
    try {
      const result = await callPromise("device.clipboard", { threadId, device: deviceId })
      if (result.text === null || result.text === "") {
        toast.info(m.devices_clipboard_empty())
        return
      }
      await navigator.clipboard.writeText(result.text)
      toast.success(m.devices_clipboard_copied())
    } catch (cause) {
      toast.error(errorMessage(cause))
    }
  }

  return (
    <section
      aria-label={m.devices_tools()}
      className="flex max-h-56 shrink-0 animate-fade-in scrollbar-gutter-auto flex-col gap-2.5 overflow-y-auto border-b border-border bg-muted/30 px-2.5 py-2"
    >
      <div className="flex flex-col gap-1">
        <span className="text-2xs font-medium text-muted-foreground">{m.devices_open_link()}</span>
        <form onSubmit={submitUrl} className="flex items-center gap-1">
          <Input
            value={url}
            onChange={(event) => {
              setUrl(event.target.value)
              setUrlInvalid(false)
            }}
            aria-label={m.devices_open_link()}
            aria-invalid={urlInvalid || undefined}
            aria-describedby={urlInvalid ? urlErrorId : undefined}
            placeholder={m.devices_open_link_placeholder()}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="h-7 min-w-0 flex-1 bg-background px-2 font-mono text-2xs"
          />
          <Button type="submit" variant="outline" size="xs" disabled={url.trim() === ""} className="px-1.5">
            <ArrowUpRightIcon aria-hidden />
            {m.devices_open_link()}
          </Button>
        </form>
        {urlInvalid && (
          <p id={urlErrorId} role="alert" className="text-xs text-destructive">
            {m.devices_open_link_invalid()}
          </p>
        )}
        {recentLinks.length > 0 && (
          <RecentChips
            label={m.devices_recent_links()}
            items={recentLinks}
            icon={<LinkIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />}
            onPick={(value) => {
              startTransition(() => setUrl(value))
              openLink(value)
            }}
          />
        )}
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-2xs font-medium text-muted-foreground">{m.devices_launch_app()}</span>
        <form onSubmit={submitApp} className="flex items-center gap-1">
          <Input
            value={app}
            onChange={(event) => setApp(event.target.value)}
            aria-label={m.devices_launch_app()}
            placeholder={m.devices_launch_app_placeholder()}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="h-7 min-w-0 flex-1 bg-background px-2 font-mono text-2xs"
          />
          <Button
            type="submit"
            variant="outline"
            size="xs"
            disabled={launching || app.trim() === ""}
            className="px-1.5"
          >
            <PlayIcon aria-hidden />
            {m.devices_launch_app_button()}
          </Button>
        </form>
        {recentApps.length > 0 && (
          <RecentChips
            label={m.devices_recent_apps()}
            items={recentApps}
            icon={<PlayIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />}
            disabled={launching}
            onPick={(value) => {
              startTransition(() => setApp(value))
              launchApp(value)
            }}
          />
        )}
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs font-medium text-muted-foreground">{m.devices_clipboard()}</span>
        <div className="flex items-center gap-1.5">
          <Button variant="outline" size="xs" action={sendClipboard}>
            <UploadIcon aria-hidden />
            {m.devices_clipboard_send()}
          </Button>
          <Button variant="outline" size="xs" action={readClipboard}>
            <CopyIcon aria-hidden />
            {m.devices_clipboard_read()}
          </Button>
        </div>
      </div>
    </section>
  )
}

interface RecentChipsProps {
  readonly label: string
  readonly items: ReadonlyArray<string>
  readonly icon: React.ReactNode
  readonly disabled?: boolean
  readonly onPick: (value: string) => void
}

function RecentChips({ label, items, icon, disabled = false, onPick }: RecentChipsProps) {
  return (
    <div aria-label={label} className="flex flex-wrap items-center gap-1">
      {items.map((item) => (
        <Button
          key={item}
          type="button"
          variant="secondary"
          size="xs"
          disabled={disabled}
          title={item}
          onClick={() => onPick(item)}
          className="h-5 max-w-full gap-1 px-1.5 font-mono text-2xs"
        >
          {icon}
          <span className="truncate">{item}</span>
        </Button>
      ))}
    </div>
  )
}
