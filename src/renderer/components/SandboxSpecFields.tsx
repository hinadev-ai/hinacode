import { useAtomValue } from "@effect/atom-react"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { ReactNode } from "react"
import type { SandboxCreate, SandboxCreateOptions, SandboxProvider, SandboxSettings } from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { sandboxOptionsAtom } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import {
  type BoatSpec,
  boatCreateOf,
  BoatSpecFields,
  type ConfiguredBoatOptions,
  newBoatSpec,
} from "./BoatSpecFields.tsx"
import {
  type ConfiguredInstaboxOptions,
  type InstaboxSpec,
  instaboxCreateOf,
  InstaboxSpecFields,
  newInstaboxSpec,
} from "./InstaboxSpecFields.tsx"
import { BoatLogoIcon } from "./icons/BoatLogoIcon.tsx"
import { InstaboxLogoIcon } from "./icons/InstaboxLogoIcon.tsx"
import { FieldError } from "./ui/field.tsx"

export const sandboxProviderName: Record<SandboxProvider, string> = {
  // oxlint-disable-next-line hinacode/no-hardcoded-copy
  boat: "boat.dev",
  // oxlint-disable-next-line hinacode/no-hardcoded-copy
  instabox: "InstaBox",
}

export function SandboxProviderLabel({ provider }: { provider: SandboxProvider }) {
  return (
    <span className="flex items-center gap-2">
      {provider === "boat" ? (
        <BoatLogoIcon className="size-[1.25em] shrink-0 text-provider-boat" />
      ) : (
        <InstaboxLogoIcon className="size-[1.25em] shrink-0" />
      )}
      {sandboxProviderName[provider]}
    </span>
  )
}

export type ConfiguredSandboxOptions = Extract<SandboxCreateOptions, { configured: true }>

export type SandboxSpec =
  | { readonly provider: "boat"; readonly options: ConfiguredBoatOptions; readonly spec: BoatSpec }
  | { readonly provider: "instabox"; readonly options: ConfiguredInstaboxOptions; readonly spec: InstaboxSpec }

export const newSandboxSpec = (options: ConfiguredSandboxOptions, settings: SandboxSettings): SandboxSpec =>
  options.provider === "boat"
    ? { provider: "boat", options, spec: newBoatSpec(options, settings) }
    : { provider: "instabox", options, spec: newInstaboxSpec(options) }

export const sandboxCreateOf = (value: SandboxSpec, name: string): SandboxCreate | null => {
  if (value.provider === "boat") {
    const create = boatCreateOf(value.spec, name)
    return create && { provider: "boat", ...create }
  }
  const create = instaboxCreateOf(value.spec, name)
  return create && { provider: "instabox", ...create }
}

export function SandboxOptions({
  provider,
  children,
}: {
  provider: SandboxProvider
  children: (options: ConfiguredSandboxOptions) => ReactNode
}) {
  return AsyncResult.builder(useAtomValue(sandboxOptionsAtom(provider)))
    .onInitial(() => (
      <p className="text-sm text-muted-foreground">
        {m.sandboxes_loading({ provider: sandboxProviderName[provider] })}
      </p>
    ))
    .onFailure((cause) => <FieldError>{errorMessage(Cause.squash(cause))}</FieldError>)
    .onSuccess((options) => (options.configured ? children(options) : null))
    .render()
}

export function SandboxSpecFields({
  idPrefix,
  value,
  onChange,
  canNeverStop,
}: {
  idPrefix: string
  value: SandboxSpec
  onChange: (next: SandboxSpec) => void
  canNeverStop: boolean
}) {
  return value.provider === "boat" ? (
    <BoatSpecFields
      idPrefix={idPrefix}
      options={value.options}
      spec={value.spec}
      onChange={(spec) => onChange({ ...value, spec })}
      canNeverStop={canNeverStop}
    />
  ) : (
    <InstaboxSpecFields
      idPrefix={idPrefix}
      options={value.options}
      spec={value.spec}
      onChange={(spec) => onChange({ ...value, spec })}
    />
  )
}
