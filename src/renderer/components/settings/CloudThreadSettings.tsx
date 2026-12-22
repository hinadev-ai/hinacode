import { useAtomSet } from "@effect/atom-react"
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
  PlainSelect,
  snapshotItems,
} from "../BoatSpecFields.tsx"
import { SandboxOptions } from "../SandboxSpecFields.tsx"
import { Field, FieldError, FieldLabel } from "../ui/field.tsx"
import { Input } from "../ui/input.tsx"
import { SettingsGroup, SettingsSection } from "./SettingsSection.tsx"

const ACCOUNT_DEFAULT = ""

const placementLabel: Record<ThreadPlacement, () => string> = {
  local: m.cloud_threads_placement_local,
  cloud: m.cloud_threads_placement_cloud,
  auto: m.cloud_threads_placement_auto,
}

export function CloudThreadSettings() {
  return (
    <SettingsSection title={m.cloud_threads_title()} description={m.cloud_threads_description()}>
      <SettingsGroup>
        <SandboxOptions provider="boat">
          {(options) => (options.provider === "boat" ? <CloudThreadFields options={options} /> : null)}
        </SandboxOptions>
      </SettingsGroup>
    </SettingsSection>
  )
}

function CloudThreadFields({ options }: { options: ConfiguredBoatOptions }) {
  const { sandboxes } = useSettings(null)
  const update = useAtomSet(updateSettingsAtom(null), { mode: "promise" })
  const [error, setError] = useState<string | null>(null)

  const save = (patch: Partial<SandboxSettings>) => {
    setError(null)
    update({ sandboxes: patch }).catch((cause) => setError(errorMessage(cause)))
  }

  return (
    <>
      <Field orientation="horizontal">
        <FieldLabel htmlFor="cloud-threads-placement">{m.cloud_threads_placement()}</FieldLabel>
        <PlainSelect
          id="cloud-threads-placement"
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
        unit={m.cloud_threads_max_running_unit()}
        range={MAX_RUNNING_RANGE}
        value={sandboxes.maxRunning}
        onSave={(maxRunning) => save({ maxRunning })}
      />
      <Field orientation="horizontal">
        <FieldLabel htmlFor="cloud-threads-from">{m.boat_machine_from()}</FieldLabel>
        <PlainSelect
          id="cloud-threads-from"
          items={snapshotItems(options, sandboxes.snapshot ?? "")}
          value={sandboxes.snapshot ?? ""}
          onChange={(name) => save({ snapshot: name || null })}
        />
      </Field>
      <Field orientation="horizontal">
        <FieldLabel htmlFor="cloud-threads-size">{m.boat_machine_type()}</FieldLabel>
        <PlainSelect
          id="cloud-threads-size"
          items={boatSizeItems()}
          value={sandboxes.size}
          onChange={(size) => isBoatSize(size) && save({ size })}
        />
      </Field>
      <Field orientation="horizontal">
        <FieldLabel htmlFor="cloud-threads-environment">{m.boat_machine_environment()}</FieldLabel>
        <PlainSelect
          id="cloud-threads-environment"
          items={[
            { value: ACCOUNT_DEFAULT, label: m.cloud_threads_environment_default() },
            ...options.environments.map(({ name }) => ({ value: name, label: name })),
          ]}
          value={sandboxes.environment ?? ACCOUNT_DEFAULT}
          onChange={(name) => save({ environment: name || null })}
        />
      </Field>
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
        label={m.boat_machine_auto_stop()}
        unit={m.boat_machine_hours()}
        range={BOAT_AUTO_STOP_RANGE}
        value={sandboxes.autoStopHours}
        onSave={(autoStopHours) => save({ autoStopHours })}
      />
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
  unit: string
  range: { readonly minimum: number; readonly maximum: number }
  value: number
  onSave: (value: number) => void
}) {
  return (
    <Field orientation="horizontal">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <span className="flex items-center gap-2 text-sm">
        <Input
          key={value}
          id={id}
          type="number"
          min={range.minimum}
          max={range.maximum}
          step={1}
          defaultValue={value}
          onKeyDown={({ key, currentTarget }) => key === "Enter" && currentTarget.blur()}
          onBlur={({ currentTarget }) => {
            const next = currentTarget.valueAsNumber
            if (!currentTarget.validity.valid || Number.isNaN(next)) currentTarget.value = String(value)
            else if (next !== value) onSave(next)
          }}
          className="w-24"
        />
        {unit}
      </span>
    </Field>
  )
}
