import { useAtomSet } from "@effect/atom-react"
import { cn } from "cn"
import { useState } from "react"
import {
  BOAT_AUTO_STOP_RANGE,
  MAX_RUNNING_RANGE,
  type SandboxSettings,
  STOP_AFTER_IDLE_RANGE,
  ThreadPlacement,
} from "../../../shared/domain.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { updateSettingsAtom } from "../../lib/rpc.ts"
import { useSettings } from "../../lib/settings.ts"
import { m } from "../../paraglide/messages.js"
import {
  boatSizeItems,
  type ConfiguredBoatOptions,
  isBoatSize,
  isSnapshotMissing,
  PlainSelect,
  snapshotItems,
} from "../BoatSpecFields.tsx"
import { SandboxOptions } from "../SandboxSpecFields.tsx"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "../ui/field.tsx"
import { Input } from "../ui/input.tsx"
import { Switch } from "../ui/switch.tsx"
import { SettingsGroup, SettingsSection } from "./SettingsSection.tsx"

const ACCOUNT_DEFAULT = ""

const placementLabel: Record<ThreadPlacement, () => string> = {
  local: m.cloud_threads_placement_local,
  cloud: m.cloud_threads_placement_cloud,
  auto: m.cloud_threads_placement_auto,
}

const ROW = "flex-wrap gap-x-4"
const CONTROL = "min-w-[min(--spacing(60),100%)]"

export function CloudThreadSettings() {
  return (
    <SettingsSection title={m.cloud_threads_title()}>
      <SandboxOptions provider="boat">
        {(options) => (options.provider === "boat" ? <CloudThreadFields options={options} /> : null)}
      </SandboxOptions>
    </SettingsSection>
  )
}

function CloudThreadFields({ options }: { options: ConfiguredBoatOptions }) {
  const { sandboxes } = useSettings(null)
  const update = useAtomSet(updateSettingsAtom(null), { mode: "promise" })
  const [error, setError] = useState<string | null>(null)
  const { snapshot } = sandboxes

  const save = (patch: Partial<SandboxSettings>) => {
    setError(null)
    update({ sandboxes: patch }).catch((cause) => setError(errorMessage(cause)))
  }

  return (
    <>
      <SettingsGroup>
        <Field orientation="horizontal" className={ROW}>
          <FieldLabel htmlFor="cloud-threads-placement">{m.cloud_threads_placement()}</FieldLabel>
          <PlainSelect
            id="cloud-threads-placement"
            className={CONTROL}
            items={ThreadPlacement.literals.map((value) => ({ value, label: placementLabel[value]() }))}
            value={sandboxes.placement}
            onChange={(next) => {
              const placement = ThreadPlacement.literals.find((value) => value === next)
              if (placement !== undefined) save({ placement })
            }}
          />
        </Field>
        <WholeNumberField
          id="cloud-threads-max-running"
          label={m.cloud_threads_max_running()}
          range={MAX_RUNNING_RANGE}
          value={sandboxes.maxRunning}
          onSave={(maxRunning) => save({ maxRunning })}
        />
      </SettingsGroup>
      <SettingsGroup>
        <Field orientation="horizontal" className={ROW}>
          <FieldLabel htmlFor="cloud-threads-from">{m.cloud_threads_snapshot()}</FieldLabel>
          <PlainSelect
            id="cloud-threads-from"
            className={CONTROL}
            isInvalid={isSnapshotMissing(options.snapshots, snapshot ?? "")}
            items={snapshotItems(options.snapshots, snapshot ?? "")}
            value={snapshot ?? ""}
            onChange={(name) => save({ snapshot: name || null })}
          />
        </Field>
        <Field orientation="horizontal" className={ROW}>
          <FieldLabel htmlFor="cloud-threads-size">{m.boat_machine_type()}</FieldLabel>
          <PlainSelect
            id="cloud-threads-size"
            className={CONTROL}
            items={boatSizeItems()}
            value={sandboxes.size}
            onChange={(size) => isBoatSize(size) && save({ size })}
          />
        </Field>
        <Field orientation="horizontal" className={ROW}>
          <FieldLabel htmlFor="cloud-threads-environment">{m.boat_machine_environment()}</FieldLabel>
          <PlainSelect
            id="cloud-threads-environment"
            className={CONTROL}
            items={[
              { value: ACCOUNT_DEFAULT, label: m.cloud_threads_environment_default() },
              ...options.environments.map(({ name }) => ({ value: name, label: name })),
            ]}
            value={sandboxes.environment ?? ACCOUNT_DEFAULT}
            onChange={(name) => save({ environment: name || null })}
          />
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="cloud-threads-github-login">{m.cloud_threads_github_login()}</FieldLabel>
            <FieldDescription>{m.cloud_threads_github_login_hint()}</FieldDescription>
          </FieldContent>
          <Switch
            id="cloud-threads-github-login"
            checked={sandboxes.sendGitHubLogin}
            onCheckedChange={(sendGitHubLogin) => save({ sendGitHubLogin })}
          />
        </Field>
      </SettingsGroup>
      <SettingsGroup>
        <WholeNumberField
          id="cloud-threads-stop-after-idle"
          label={m.cloud_threads_stop_after_idle()}
          unit={m.cloud_threads_minutes()}
          range={STOP_AFTER_IDLE_RANGE}
          value={sandboxes.stopAfterIdleMinutes}
          onSave={(stopAfterIdleMinutes) => save({ stopAfterIdleMinutes })}
        />
        <WholeNumberField
          id="cloud-threads-auto-stop"
          label={m.cloud_threads_always_stop()}
          unit={m.boat_machine_hours()}
          range={BOAT_AUTO_STOP_RANGE}
          value={sandboxes.autoStopHours}
          onSave={(autoStopHours) => save({ autoStopHours })}
        />
      </SettingsGroup>
      {error && <FieldError>{error}</FieldError>}
    </>
  )
}

function WholeNumberField({
  id,
  label,
  unit,
  range,
  value,
  onSave,
}: {
  id: string
  label: string
  unit?: string
  range: { readonly minimum: number; readonly maximum: number }
  value: number
  onSave: (value: number) => void
}) {
  const [isInvalid, setIsInvalid] = useState(false)
  return (
    <Field orientation="horizontal" className={ROW}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div
        className={cn(
          CONTROL,
          "flex h-8 items-center gap-1.5 rounded-lg border border-input px-2.5 text-sm transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring has-aria-invalid:border-destructive has-aria-invalid:ring-2 has-aria-invalid:ring-destructive/20 dark:bg-foreground/5",
        )}
      >
        <Input
          key={value}
          id={id}
          type="number"
          min={range.minimum}
          max={range.maximum}
          step={1}
          required
          defaultValue={value}
          aria-invalid={isInvalid || undefined}
          aria-describedby={`${id}-unit ${id}-error`}
          onChange={() => setIsInvalid(false)}
          onKeyDown={({ key, nativeEvent, currentTarget }) =>
            key === "Enter" && !nativeEvent.isComposing && currentTarget.blur()
          }
          onBlur={({ currentTarget }) => {
            const isValid = currentTarget.validity.valid
            setIsInvalid(!isValid)
            if (isValid && currentTarget.valueAsNumber !== value) onSave(currentTarget.valueAsNumber)
          }}
          className="h-full flex-1 rounded-none border-0 px-0 focus-visible:ring-0 aria-invalid:ring-0 dark:bg-transparent"
        />
        {unit !== undefined && (
          <span id={`${id}-unit`} className="text-muted-foreground">
            {unit}
          </span>
        )}
      </div>
      {isInvalid && (
        <FieldError id={`${id}-error`} className="basis-full text-end">
          {m.cloud_threads_out_of_range({ minimum: String(range.minimum), maximum: String(range.maximum) })}
        </FieldError>
      )}
    </Field>
  )
}
