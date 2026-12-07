import { useAtomMount, useAtomSubscribe } from "@effect/atom-react"
import type { ProviderId } from "@shared/agent.ts"
import type { Settings } from "@shared/domain.ts"
import { startTransition, useState } from "react"
import { providers, effortLabel } from "@/components/composer"
import { SettingsRow } from "@/components/settings-rows"
import { OptionRow, Section, Sheet } from "@/components/sheet"
import { ProviderColors } from "@/constants/theme"
import { useScheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { reportFailure } from "@/lib/remote"
import { modelsLoadAtom, modelsOn, modelsSheetAtom, useModels } from "@/stores/models"

const AGENT_DEFAULT_MODEL = ""
const DEFAULT_EFFORT = "default"

export interface AgentChoice {
  readonly provider: ProviderId
  readonly model: string
  readonly effort: string | null
}

export function RoutineAgentRow({
  server,
  settings,
  choices,
  value,
  onChange,
  onError,
}: {
  server: string
  settings: Pick<Settings, "defaultModel">
  choices: readonly ProviderId[]
  value: AgentChoice
  onChange: (next: Partial<AgentChoice>) => void
  onError: (message: string) => void
}) {
  const scheme = useScheme()
  const [open, setOpen] = useState(false)
  const { provider, model, effort } = value
  const listed = useModels((state) => modelsOn(state, server, provider)) ?? []
  useAtomMount(modelsLoadAtom(server, provider))
  useAtomSubscribe(modelsSheetAtom(server, provider, open), reportFailure(onError))
  const current = listed.find((candidate) => candidate.id === model)
  const defaultModel = settings.defaultModel[provider]
  const defaultLabel =
    defaultModel === null
      ? copy("mobile_settings_agent_default")
      : copy("routines_model_default_named", {
          model: listed.find((candidate) => candidate.id === defaultModel)?.label ?? defaultModel,
        })
  const modelText = model === AGENT_DEFAULT_MODEL ? defaultLabel : (current?.label ?? model)
  const shownProviders = choices.includes(provider) ? choices : [provider, ...choices]
  const efforts = current?.efforts ?? []

  const pickModel = (next: string) => {
    const supported = listed.find((candidate) => candidate.id === next)?.efforts ?? []
    onChange({ model: next, ...(effort !== null && !supported.includes(effort) ? { effort: null } : {}) })
  }

  return (
    <>
      <SettingsRow
        icon={providers[provider].icon}
        iconColor={ProviderColors[scheme][provider]}
        label={providers[provider].label}
        value={effort === null ? modelText : `${modelText} · ${effortLabel(effort)}`}
        monospace={model !== AGENT_DEFAULT_MODEL}
        onPress={() => startTransition(() => setOpen(true))}
      />
      <Sheet title={copy("mobile_composer_settings")} open={open} onClose={() => startTransition(() => setOpen(false))} fit>
        <Section title={copy("mobile_composer_agent")}>
          {shownProviders.map((candidate) => (
            <OptionRow
              key={candidate}
              label={providers[candidate].label}
              icon={providers[candidate].icon}
              iconColor={ProviderColors[scheme][candidate]}
              selected={candidate === provider}
              onPress={() =>
                candidate !== provider && onChange({ provider: candidate, model: AGENT_DEFAULT_MODEL, effort: null })
              }
            />
          ))}
        </Section>
        <Section title={copy("mobile_composer_model")}>
          <OptionRow
            label={defaultLabel}
            selected={model === AGENT_DEFAULT_MODEL}
            onPress={() => pickModel(AGENT_DEFAULT_MODEL)}
          />
          {listed.map((candidate) => (
            <OptionRow
              key={candidate.id}
              label={candidate.label}
              selected={candidate.id === model}
              onPress={() => pickModel(candidate.id)}
            />
          ))}
          {model !== AGENT_DEFAULT_MODEL && current === undefined && (
            <OptionRow label={model} monospace selected onPress={() => pickModel(model)} />
          )}
        </Section>
        {efforts.length > 0 && (
          <Section title={copy("mobile_composer_effort")}>
            {[
              {
                value: DEFAULT_EFFORT,
                label: current?.defaultEffort
                  ? copy("mobile_composer_effort_default_named", { effort: effortLabel(current.defaultEffort) })
                  : copy("mobile_composer_effort_default"),
              },
              ...efforts.map((option) => ({ value: option, label: effortLabel(option) })),
            ].map((option) => (
              <OptionRow
                key={option.value}
                label={option.label}
                selected={(effort ?? DEFAULT_EFFORT) === option.value}
                onPress={() => onChange({ effort: option.value === DEFAULT_EFFORT ? null : option.value })}
              />
            ))}
          </Section>
        )}
      </Sheet>
    </>
  )
}
