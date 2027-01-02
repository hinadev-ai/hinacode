import { environmentName, useMachines } from "../lib/environments.ts"
import type { EnvironmentId } from "../lib/rpc.ts"
import { inBrowser } from "../lib/runtime.ts"
import { m } from "../paraglide/messages.js"
import { Field, FieldDescription, FieldLabel } from "./ui/field.tsx"
import { Input } from "./ui/input.tsx"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.tsx"

const THIS_MACHINE = ""

export const useDefaultEnvironment = (): EnvironmentId => {
  const clouds = useMachines()
  return inBrowser() ? (clouds[0]?.id ?? null) : null
}

interface WhereFieldProps {
  readonly editable: boolean
  readonly value: EnvironmentId
  readonly hint?: string | undefined
  readonly onChange: (environment: EnvironmentId) => void
}

export function WhereField({ editable, value, hint, onChange }: WhereFieldProps) {
  const clouds = useMachines()
  if (clouds.length === 0 && value === null) return null
  if (!editable)
    return (
      <Field>
        <FieldLabel htmlFor="project-where">{m.project_where_label()}</FieldLabel>
        <Input id="project-where" readOnly value={environmentName(value, clouds)} />
      </Field>
    )
  const items = [
    ...(inBrowser() ? [] : [{ value: THIS_MACHINE, label: m.environment_this_machine() }]),
    ...clouds.map((cloud) => ({ value: cloud.id, label: cloud.name })),
  ]
  return (
    <Field>
      <FieldLabel htmlFor="project-where">{m.project_where_label()}</FieldLabel>
      <div>
        <Select
          items={items}
          value={value ?? THIS_MACHINE}
          onValueChange={(next) => typeof next === "string" && onChange(next === THIS_MACHINE ? null : next)}
        >
          <SelectTrigger id="project-where" className="w-56">
            <SelectValue />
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
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  )
}
