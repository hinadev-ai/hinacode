import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { AccountProviderId, type AgentProfile } from "../../shared/agent.ts"
import type { ProjectAccounts, ProjectAccountsPatch } from "../../shared/domain.ts"
import { useDefaultAccountName } from "../lib/accounts.ts"
import { accountsAtom, type EnvironmentId } from "../lib/rpc.ts"
import { useSettings } from "../lib/settings.ts"
import { m } from "../paraglide/messages.js"
import { ProviderIcon, providerLabel } from "./ProviderIcon.tsx"
import { Field, FieldLabel } from "./ui/field.tsx"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.tsx"

const INHERIT = "inherit"

interface ProjectAccountsFieldProps {
  readonly environment: EnvironmentId
  readonly value: ProjectAccounts
  readonly onChange: (patch: ProjectAccountsPatch) => void
}

export function ProjectAccountsField({ environment, value, onChange }: ProjectAccountsFieldProps) {
  const all = AsyncResult.getOrElse(useAtomValue(accountsAtom(environment)), (): ReadonlyArray<AgentProfile> => [])
  const providers = AccountProviderId.literals.filter((provider) =>
    all.some((account) => account.provider === provider),
  )
  if (providers.length === 0) return null
  return (
    <section aria-label={m.project_accounts_title()} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">{m.project_accounts_title()}</h3>
        <p className="text-sm text-muted-foreground">{m.project_accounts_hint()}</p>
      </div>
      {providers.map((provider) => (
        <ProviderAccountSelect
          key={provider}
          environment={environment}
          provider={provider}
          accounts={all.filter((account) => account.provider === provider)}
          value={value[provider]}
          onChange={(accountId) => onChange({ [provider]: accountId })}
        />
      ))}
    </section>
  )
}

function ProviderAccountSelect({
  environment,
  provider,
  accounts,
  value,
  onChange,
}: {
  readonly environment: EnvironmentId
  readonly provider: AccountProviderId
  readonly accounts: ReadonlyArray<AgentProfile>
  readonly value: string | undefined
  readonly onChange: (accountId: string | null) => void
}) {
  const globalId = useSettings(environment).defaultAccount[provider]
  const loginName = useDefaultAccountName(environment, provider)
  const globalName = accounts.find(({ id }) => id === globalId)?.name ?? loginName
  const inputId = `project-account-${provider}`
  const items = [
    { value: INHERIT, label: m.project_account_inherit({ account: globalName }) },
    ...accounts.map((account) => ({ value: account.id, label: account.name })),
  ]
  const selected = value !== undefined && accounts.some(({ id }) => id === value) ? value : INHERIT
  return (
    <Field orientation="horizontal">
      <FieldLabel htmlFor={inputId} className="flex-1">
        <ProviderIcon provider={provider} />
        {m.project_account_label({ agent: providerLabel[provider]() })}
      </FieldLabel>
      <div className="min-w-0 basis-56">
        <Select
          items={items}
          value={selected}
          onValueChange={(next) => next !== null && onChange(next === INHERIT ? null : next)}
        >
          <SelectTrigger id={inputId} className="w-full">
            <SelectValue className="truncate" />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </Field>
  )
}
