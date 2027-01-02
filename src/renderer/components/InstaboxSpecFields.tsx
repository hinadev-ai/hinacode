import type { InstaboxMachineCreate, InstaboxSource, SandboxCreateOptions } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"
import { PlainSelect, ToggleField } from "./BoatSpecFields.tsx"
import { Field, FieldLabel } from "./ui/field.tsx"
import { Textarea } from "./ui/textarea.tsx"

export type ConfiguredInstaboxOptions = Extract<SandboxCreateOptions, { provider: "instabox"; configured: true }>

export interface InstaboxSpec {
  readonly from: string
  readonly secrets: boolean
  readonly setupScript: string
}

const DESCRIPTION_LENGTH = 48

const templateValue = (id: string) => `template:${id}`
const snapshotValue = (id: string) => `snapshot:${id}`

const sourceOf = (value: string): InstaboxSource | null => {
  const [kind, ...rest] = value.split(":")
  const id = rest.join(":")
  if (id === "") return null
  if (kind === "template") return { template: id }
  if (kind === "snapshot") return { snapshot: id }
  return null
}

const shorten = (text: string) =>
  text.length > DESCRIPTION_LENGTH ? `${text.slice(0, DESCRIPTION_LENGTH - 1).trimEnd()}…` : text

export const newInstaboxSpec = (options: ConfiguredInstaboxOptions): InstaboxSpec => {
  const template = options.templates.find((item) => item.isDefault) ?? options.templates[0]
  const snapshot = options.snapshots[0]
  return {
    from: template ? templateValue(template.id) : snapshot ? snapshotValue(snapshot.id) : "",
    secrets: true,
    setupScript: "",
  }
}

export const instaboxCreateOf = (spec: InstaboxSpec, name: string): InstaboxMachineCreate | null => {
  const from = sourceOf(spec.from)
  return from === null ? null : { name, from, secrets: spec.secrets, setupScript: spec.setupScript }
}

export function InstaboxSpecFields({
  idPrefix,
  options,
  spec,
  onChange,
}: {
  idPrefix: string
  options: ConfiguredInstaboxOptions
  spec: InstaboxSpec
  onChange: (next: InstaboxSpec) => void
}) {
  const patch = (next: Partial<InstaboxSpec>) => onChange({ ...spec, ...next })
  const fromItems = [
    ...options.templates.map((template) => ({
      value: templateValue(template.id),
      label: template.description === "" ? template.id : `${template.id}: ${shorten(template.description)}`,
    })),
    ...options.snapshots.map((snapshot) => ({
      value: snapshotValue(snapshot.id),
      label: m.sandboxes_instabox_snapshot({ name: snapshot.name || snapshot.id }),
    })),
  ]

  return (
    <>
      {fromItems.length > 0 && (
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-from`}>{m.boat_machine_from()}</FieldLabel>
          <PlainSelect
            id={`${idPrefix}-from`}
            items={fromItems}
            value={spec.from}
            onChange={(value) => patch({ from: value })}
          />
        </Field>
      )}
      <ToggleField
        id={`${idPrefix}-secrets`}
        label={m.sandboxes_instabox_secrets()}
        hint={m.sandboxes_instabox_secrets_hint()}
        checked={spec.secrets}
        onCheckedChange={(checked) => patch({ secrets: checked })}
      />
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-setup`}>{m.boat_machine_setup()}</FieldLabel>
        <Textarea
          id={`${idPrefix}-setup`}
          rows={3}
          value={spec.setupScript}
          onChange={(event) => patch({ setupScript: event.target.value })}
          // oxlint-disable-next-line hinacode/no-hardcoded-copy
          placeholder={"#!/bin/bash\nnpm install"}
          spellCheck={false}
          className="font-mono text-xs"
        />
      </Field>
    </>
  )
}
