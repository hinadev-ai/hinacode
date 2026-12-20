import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type FormEvent, type ReactNode, useState, useTransition } from "react"
import type { BoatSandboxSummary, Environment } from "../../../shared/domain.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { boatMachineOptionsAtom, connectBoatMachineAtom, saveBoatSnapshotAtom } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { useUi } from "../../stores/ui.ts"
import {
  boatCreateOf,
  BoatSpecFields,
  type ConfiguredBoatOptions,
  newBoatSpec,
  PlainSelect,
  rememberStartFrom,
} from "../BoatSpecFields.tsx"
import { Button } from "../ui/button.tsx"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "../ui/field.tsx"
import { Input } from "../ui/input.tsx"
import { SecretField } from "./IntegrationSettings.tsx"
import { settingsSurfaceClass } from "./SettingsSection.tsx"

const NEW_SANDBOX = "new"

export function BoatOptions({ children }: { children: (options: ConfiguredBoatOptions) => ReactNode }) {
  const options = useAtomValue(boatMachineOptionsAtom)
  return AsyncResult.builder(options)
    .onInitial(() => <p className="text-sm text-muted-foreground">{m.boat_machine_loading()}</p>)
    .onFailure((cause) => <FieldError>{errorMessage(Cause.squash(cause))}</FieldError>)
    .onSuccess((value) =>
      value.configured ? (
        children(value)
      ) : (
        <SecretField
          name="boat.apiKey"
          label={m.settings_boat_key_label()}
          placeholder={m.settings_boat_key_placeholder()}
          hint={m.boat_machine_key_hint()}
        />
      ),
    )
    .render()
}

export function BoatMachineForm() {
  return (
    <section aria-labelledby="environment-boat-title" className={cn(settingsSurfaceClass, "flex flex-col gap-4 p-4")}>
      <h3 id="environment-boat-title" className="text-sm font-medium">
        {m.boat_machine_title()}
      </h3>
      <BoatOptions>
        {(options) => (
          <>
            <BoatMachineFields options={options} />
            {options.sandboxes.length > 0 && <BoatSnapshotForm sandboxes={options.sandboxes} />}
          </>
        )}
      </BoatOptions>
    </section>
  )
}

function BoatMachineFields({ options }: { options: ConfiguredBoatOptions }) {
  const connect = useAtomSet(connectBoatMachineAtom, { mode: "promise" })
  const setAddProjectOpen = useUi((state) => state.setAddProjectOpen)
  const [sandbox, setSandbox] = useState(NEW_SANDBOX)
  const [name, setName] = useState("")
  const [spec, setSpec] = useState(() => newBoatSpec(options, 1))
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<Environment | null>(null)
  const [pending, startConnect] = useTransition()
  const creating = sandbox === NEW_SANDBOX
  const create = boatCreateOf(spec, name)

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (creating && create === null) return
    startConnect(async () => {
      setError(null)
      setAdded(null)
      try {
        setAdded(await connect({ sandbox: creating && create !== null ? { create } : { id: sandbox } }))
        if (creating) rememberStartFrom(spec.from)
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })
  }

  const sandboxItems = [
    { value: NEW_SANDBOX, label: m.boat_machine_new_sandbox() },
    ...options.sandboxes.map((item) => ({ value: item.id, label: `${item.name || item.id} (${item.state})` })),
  ]

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="boat-machine-sandbox">{m.boat_machine_sandbox()}</FieldLabel>
          <PlainSelect id="boat-machine-sandbox" items={sandboxItems} value={sandbox} onChange={setSandbox} />
        </Field>
        {creating && (
          <>
            <Field>
              <FieldLabel htmlFor="boat-machine-name">{m.environment_name_label()}</FieldLabel>
              <Input
                id="boat-machine-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                spellCheck={false}
                autoComplete="off"
                className="w-64"
              />
            </Field>
            <BoatSpecFields idPrefix="boat-machine" options={options} spec={spec} onChange={setSpec} canNeverStop />
          </>
        )}
      </FieldGroup>
      {error && <FieldError className="whitespace-pre-wrap">{error}</FieldError>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" disabled={pending || (creating && create === null)}>
          {pending ? m.boat_machine_setting_up() : creating ? m.boat_machine_create() : m.boat_machine_connect()}
        </Button>
        <output className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          {added && (
            <>
              <span>{m.environment_added({ name: added.name })}</span>
              <Button type="button" variant="outline" size="sm" onClick={() => setAddProjectOpen(true, added.id)}>
                {m.environment_add_project_on({ name: added.name })}
              </Button>
            </>
          )}
        </output>
      </div>
    </form>
  )
}

function BoatSnapshotForm({ sandboxes }: { sandboxes: ReadonlyArray<BoatSandboxSummary> }) {
  const save = useAtomSet(saveBoatSnapshotAtom, { mode: "promise" })
  const [chosen, setChosen] = useState("")
  const [name, setName] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [pending, startSave] = useTransition()
  const sandboxId = sandboxes.some((sandbox) => sandbox.id === chosen) ? chosen : (sandboxes[0]?.id ?? "")
  const snapshotName = name.trim()

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (snapshotName === "") return
    startSave(async () => {
      setError(null)
      setSaved(null)
      try {
        await save({ sandboxId, name: snapshotName })
        rememberStartFrom(snapshotName)
        setSaved(snapshotName)
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })
  }

  return (
    <form onSubmit={onSubmit} aria-labelledby="boat-snapshot-title" className="flex flex-col gap-4 border-t pt-4">
      <div className="flex flex-col gap-1">
        <h4 id="boat-snapshot-title" className="text-sm font-medium">
          {m.boat_snapshot_title()}
        </h4>
        <FieldDescription>{m.boat_snapshot_hint()}</FieldDescription>
      </div>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="boat-snapshot-sandbox">{m.boat_machine_sandbox()}</FieldLabel>
          <PlainSelect
            id="boat-snapshot-sandbox"
            items={sandboxes.map((item) => ({ value: item.id, label: `${item.name || item.id} (${item.state})` }))}
            value={sandboxId}
            onChange={setChosen}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="boat-snapshot-name">{m.boat_snapshot_name()}</FieldLabel>
          <Input
            id="boat-snapshot-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            className="w-64"
          />
        </Field>
      </FieldGroup>
      {error && <FieldError className="whitespace-pre-wrap">{error}</FieldError>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" variant="outline" disabled={pending || snapshotName === ""}>
          {pending ? m.boat_snapshot_saving() : m.boat_snapshot_save()}
        </Button>
        <output className="text-sm">{saved && m.boat_snapshot_saved({ name: saved })}</output>
      </div>
    </form>
  )
}
