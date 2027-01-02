import { VolumeUpIcon } from "@hinacode/icons"
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { detectPlatform } from "@tanstack/react-hotkeys"
import { AsyncResult } from "effect/reactivity"
import { type ReactNode, useEffect, useState } from "react"
import { toast } from "sonner"
import type { ClientSettings, ThreadAlert } from "../../../shared/domain.ts"
import { errorMessage, toastError } from "../../lib/errorMessage.ts"
import { notify, playChime } from "../../lib/notify.ts"
import { callPromise, notificationPermissionAtom, updateClientSettingsAtom } from "../../lib/rpc.ts"
import { inBrowser } from "../../lib/runtime.ts"
import { useClientSettings } from "../../lib/settings.ts"
import { isNotificationsMuted } from "../../lib/threadNotifications.ts"
import { useNow } from "../../lib/useNow.ts"
import { m } from "../../paraglide/messages.js"
import { useLocale } from "../../stores/locale.ts"
import { Button } from "../ui/button.tsx"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel, FieldTitle } from "../ui/field.tsx"
import { Switch } from "../ui/switch.tsx"
import { SettingsGroup, SettingsPageAction, SettingsSection } from "./SettingsSection.tsx"

type Notifications = ClientSettings["notifications"]

const ONE_HOUR_MS = 60 * 60 * 1000
const FOUR_HOURS_MS = 4 * ONE_HOUR_MS

const chimePreviews: ReadonlyArray<{
  readonly alert: ThreadAlert
  readonly label: () => string
}> = [
  { alert: "completed", label: m.settings_notification_chime_completed },
  { alert: "needsInput", label: m.settings_notification_chime_input },
  { alert: "failed", label: m.settings_notification_chime_failed },
]

const toggles: ReadonlyArray<{
  readonly key: keyof Pick<Notifications, "completed" | "needsInput" | "failed">
  readonly label: () => string
  readonly hint: () => string
}> = [
  {
    key: "completed",
    label: m.settings_notifications_completed,
    hint: m.settings_notifications_completed_hint,
  },
  {
    key: "needsInput",
    label: m.settings_notifications_needs_input,
    hint: m.settings_notifications_needs_input_hint,
  },
  { key: "failed", label: m.settings_notifications_failed, hint: m.settings_notifications_failed_hint },
]

export function NotificationSettings() {
  const { notifications, menuBarIcon, quitGuard } = useClientSettings()
  const locale = useLocale((state) => state.locale)
  const now = useNow()
  const updateClientSettings = useAtomSet(updateClientSettingsAtom, { mode: "promise" })
  const [error, setError] = useState<string | null>(null)
  const desktop = !inBrowser()
  const mac = desktop && detectPlatform() === "mac"
  const muted = isNotificationsMuted(notifications, now)
  const mutedUntilTime =
    muted && notifications.mutedUntil !== null
      ? new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(
          new Date(notifications.mutedUntil),
        )
      : null

  const save = async (patch: Partial<Notifications>) => {
    setError(null)
    try {
      await updateClientSettings({ notifications: patch })
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  const saveClient = async (patch: Partial<Pick<ClientSettings, "menuBarIcon" | "quitGuard">>) => {
    setError(null)
    try {
      await updateClientSettings(patch)
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  const muteFor = (durationMs: number) => save({ mutedUntil: new Date(Date.now() + durationMs).toISOString() })

  const sendTest = async () => {
    const title = m.app_name()
    const body = m.notification_test()
    if (desktop) {
      const shown = await callPromise("notifications.test", { title, body })
      if (!shown) {
        notify("desktop", { alert: "completed", title, body, sound: notifications.sound })
      }
      toast.success(m.settings_notification_test_sent())
      return
    }
    notify("desktop", { alert: "completed", title, body, sound: notifications.sound })
    toast.success(m.settings_notification_test_sent())
  }

  return (
    <SettingsSection>
      <SettingsPageAction>
        <Button variant="outline" size="sm" action={() => sendTest().catch(toastError)}>
          {m.settings_notification_test_button()}
        </Button>
      </SettingsPageAction>
      <PermissionNotice />
      <SettingsGroup>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle>
              <span>{m.settings_notification_mute_title()}</span>
              {mutedUntilTime !== null && (
                <span className="inline-flex items-center rounded-full bg-attention/15 px-2 py-0.5 text-xs font-medium text-attention">
                  {m.tray_muted_until({ time: mutedUntilTime })}
                </span>
              )}
            </FieldTitle>
            <FieldDescription>{m.settings_notification_mute_hint()}</FieldDescription>
          </FieldContent>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button variant="outline" size="sm" action={() => muteFor(ONE_HOUR_MS)}>
              {m.settings_notification_mute_1h()}
            </Button>
            <Button variant="outline" size="sm" action={() => muteFor(FOUR_HOURS_MS)}>
              {m.settings_notification_mute_4h()}
            </Button>
            {muted && (
              <Button variant="default" size="sm" action={() => save({ mutedUntil: null })}>
                {m.settings_notification_unmute()}
              </Button>
            )}
          </div>
        </Field>
      </SettingsGroup>
      <SettingsGroup>
        {toggles.map(({ key, label, hint }) => (
          <ToggleField
            key={key}
            id={`settings-notifications-${key}`}
            label={label()}
            hint={hint()}
            checked={notifications[key]}
            onChange={(checked) => void save({ [key]: checked })}
          />
        ))}
      </SettingsGroup>
      <SettingsGroup>
        <ToggleField
          id="settings-notifications-sound"
          label={m.settings_notifications_sound()}
          hint={m.settings_notifications_sound_hint()}
          checked={notifications.sound}
          onChange={(sound) => void save({ sound })}
        />
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle>{m.settings_notification_chime_preview()}</FieldTitle>
          </FieldContent>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {chimePreviews.map(({ alert, label }) => (
              <Button
                key={alert}
                variant="outline"
                size="xs"
                className="rounded-full px-2.5"
                onClick={() => playChime(alert)}
              >
                <VolumeUpIcon aria-hidden className="size-3" />
                {label()}
              </Button>
            ))}
          </div>
        </Field>
        {mac && (
          <ToggleField
            id="settings-notifications-dock-bounce"
            label={m.settings_notification_dock_bounce()}
            hint={m.settings_notification_dock_bounce_hint()}
            checked={notifications.dockBounce}
            onChange={(dockBounce) => void save({ dockBounce })}
          />
        )}
        {desktop && (
          <ToggleField
            id="settings-menu-bar-icon"
            label={mac ? m.settings_menu_bar_icon() : m.settings_tray_icon()}
            hint={mac ? m.settings_menu_bar_icon_hint() : m.settings_tray_icon_hint()}
            checked={menuBarIcon}
            onChange={(next) => void saveClient({ menuBarIcon: next })}
          />
        )}
        {mac && (
          <ToggleField
            id="settings-quit-guard"
            label={m.settings_quit_guard()}
            hint={m.settings_quit_guard_hint()}
            checked={quitGuard}
            onChange={(next) => void saveClient({ quitGuard: next })}
          />
        )}
      </SettingsGroup>
      {error && <FieldError>{error}</FieldError>}
    </SettingsSection>
  )
}

const PERMISSION_POLL_MS = 2000

function PermissionNotice() {
  const permission = AsyncResult.getOrElse(useAtomValue(notificationPermissionAtom), () => "unknown" as const)
  const refresh = useAtomRefresh(notificationPermissionAtom)
  const [askRefused, setAskRefused] = useState(false)

  const ask = async () => {
    const outcome = await callPromise("notifications.askPermission", {
      title: m.app_name(),
      body: m.notification_test(),
    })
    if (outcome === "refused") setAskRefused(true)
    refresh()
  }
  const blocked = permission === "denied" || permission === "notDetermined"

  useEffect(() => {
    if (!blocked) return
    const timer = setInterval(refresh, PERMISSION_POLL_MS)
    return () => clearInterval(timer)
  }, [blocked, refresh])

  if (permission === "denied" || (permission === "notDetermined" && askRefused)) {
    return inBrowser() ? (
      <Notice title={m.web_notifications_denied()} body={m.web_notifications_denied_hint()} />
    ) : (
      <Notice title={m.settings_notifications_denied()} body={m.settings_notifications_denied_hint()} />
    )
  }
  if (permission === "notDetermined") {
    return (
      <Notice
        title={m.settings_notifications_not_determined()}
        body={inBrowser() ? m.web_notifications_not_determined_hint() : m.settings_notifications_not_determined_hint()}
        action={
          <Button variant="outline" size="sm" action={() => ask().catch(toastError)}>
            {m.settings_notifications_allow()}
          </Button>
        }
      />
    )
  }
  return null
}

function Notice({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex items-start gap-4 rounded-xl bg-attention/10 px-4 py-3">
      <div className="flex flex-1 flex-col gap-1">
        <p className="text-sm font-semibold text-attention">{title}</p>
        <p className="text-sm text-pretty text-muted-foreground">{body}</p>
      </div>
      {action}
    </div>
  )
}

interface ToggleFieldProps {
  readonly id: string
  readonly label: string
  readonly hint: string
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
}

function ToggleField({ id, label, hint, checked, onChange }: ToggleFieldProps) {
  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <FieldDescription>{hint}</FieldDescription>
      </FieldContent>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </Field>
  )
}
