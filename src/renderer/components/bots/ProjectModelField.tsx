import { useAtomValue } from "@effect/atom-react"
import { ChevronDownIcon } from "@hinacode/icons"
import { type ModelInfo, unlistedModel } from "../../../shared/agent.ts"
import { enabledProviders, type ProjectThreadModel } from "../../../shared/domain.ts"
import { type EnvironmentId, setUpModelsAtom } from "../../lib/rpc.ts"
import { useInstalledProviders, useSettings } from "../../lib/settings.ts"
import { m } from "../../paraglide/messages.js"
import { effortLabel } from "../ComposerControls.tsx"
import { ProviderIcon, providerLabel } from "../ProviderIcon.tsx"
import { Button } from "../ui/button.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx"
import { Field, FieldTitle } from "../ui/field.tsx"

const INHERIT = "inherit"
const DEFAULT_EFFORT = "default"

const keyOf = ({ provider, id }: Pick<ModelInfo, "provider" | "id">) => `${provider}:${id}`

interface ProjectModelFieldProps {
  readonly label: string
  readonly environment: EnvironmentId
  readonly value: ProjectThreadModel | null
  readonly inheritLabel?: string
  readonly ownAgentOnly?: boolean
  readonly onChange: (value: ProjectThreadModel | null) => void
}

export function ProjectModelField({
  label,
  environment,
  value,
  inheritLabel,
  ownAgentOnly = false,
  onChange,
}: ProjectModelFieldProps) {
  const settings = useSettings(environment)
  const enabled = enabledProviders(settings, useInstalledProviders(environment))
  const listed = useAtomValue(setUpModelsAtom(environment))
  const current =
    value === null
      ? undefined
      : (listed.find((model) => model.provider === value.provider && model.id === value.model) ??
        unlistedModel(value.model, value.provider))
  const isCurrent = (model: ModelInfo) => current !== undefined && keyOf(model) === keyOf(current)
  const offered = listed.filter((model) => {
    if (isCurrent(model)) return true
    if (ownAgentOnly && model.provider !== value?.provider) return false
    const preset = settings.modelPresets[model.provider]
    return enabled.includes(model.provider) && (preset.length === 0 || preset.includes(model.id))
  })
  const models = current === undefined || offered.some(isCurrent) ? offered : [current, ...offered]
  const providers = [...new Set(models.map(({ provider }) => provider))]
  const effort = value?.effort ?? current?.defaultEffort ?? null
  const summary = current === undefined ? (inheritLabel ?? "") : current.label

  const pickModel = (key: string) => {
    if (key === INHERIT) return onChange(null)
    const model = models.find((candidate) => keyOf(candidate) === key)
    if (model === undefined) return
    const kept = value?.effort ?? null
    onChange({
      provider: model.provider,
      model: model.id,
      effort: kept !== null && model.efforts.includes(kept) ? kept : null,
    })
  }

  const modelItems = (provider: ModelInfo["provider"]) =>
    models
      .filter((model) => model.provider === provider)
      .map((model) => (
        <DropdownMenuRadioItem key={keyOf(model)} value={keyOf(model)} closeOnClick>
          <span className="truncate">{model.label}</span>
        </DropdownMenuRadioItem>
      ))

  return (
    <Field orientation="horizontal">
      <FieldTitle className="shrink-0">{label}</FieldTitle>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              aria-label={m.thread_option_value({
                name: label,
                value: effort === null ? summary : `${summary}, ${effortLabel(effort)}`,
              })}
              className="ms-auto max-w-72 min-w-0"
            />
          }
        >
          {current && <ProviderIcon provider={current.provider} />}
          <span className="min-w-0 truncate">{summary}</span>
          {effort !== null && <span className="shrink-0 text-muted-foreground">{effortLabel(effort)}</span>}
          <ChevronDownIcon aria-hidden className="shrink-0 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuRadioGroup value={current === undefined ? INHERIT : keyOf(current)} onValueChange={pickModel}>
            {inheritLabel !== undefined && (
              <DropdownMenuRadioItem value={INHERIT} closeOnClick>
                {inheritLabel}
              </DropdownMenuRadioItem>
            )}
            {providers.length === 1
              ? modelItems(providers[0]!)
              : providers.map((provider) => (
                  <DropdownMenuSub key={provider}>
                    <DropdownMenuSubTrigger>
                      <ProviderIcon provider={provider} />
                      {providerLabel[provider]()}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="max-h-80 max-w-80">
                      {modelItems(provider)}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                ))}
          </DropdownMenuRadioGroup>
          {value !== null && current !== undefined && current.efforts.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>{m.thread_effort_picker()}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuRadioGroup
                    value={value.effort ?? DEFAULT_EFFORT}
                    onValueChange={(next: string) =>
                      onChange({ ...value, effort: next === DEFAULT_EFFORT ? null : next })
                    }
                  >
                    <DropdownMenuRadioItem value={DEFAULT_EFFORT} closeOnClick>
                      {current.defaultEffort
                        ? m.thread_effort_default_named({ effort: effortLabel(current.defaultEffort) })
                        : m.thread_effort_default()}
                    </DropdownMenuRadioItem>
                    {current.efforts.map((option) => (
                      <DropdownMenuRadioItem key={option} value={option} closeOnClick>
                        {effortLabel(option)}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </Field>
  )
}
