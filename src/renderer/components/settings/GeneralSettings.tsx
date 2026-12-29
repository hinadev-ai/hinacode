import { useAtomSet } from "@effect/atom-react"
import { useState } from "react"
import { Locale } from "../../../shared/domain.ts"
import { updateClientSettingsAtom } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { useLocale } from "../../stores/locale.ts"
import { Field, FieldContent, FieldError, FieldLabel } from "../ui/field.tsx"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select.tsx"
import { MachineSetup } from "./MachineSetup.tsx"
import { SettingsGroup } from "./SettingsSection.tsx"
import { errorMessage } from "../../lib/errorMessage.ts"

const localeLabel = {
  en: m.locale_en,
  "zh-TW": m.locale_zh_tw,
  "zh-CN": m.locale_zh_cn,
  ja: m.locale_ja,
} satisfies Record<Locale, () => string>
const isLocale = (value: unknown): value is Locale => Locale.literals.some((locale) => locale === value)

export function GeneralSettings() {
  const locale = useLocale((state) => state.locale)
  const applyLocale = useLocale((state) => state.apply)
  const updateClientSettings = useAtomSet(updateClientSettingsAtom, { mode: "promise" })
  const [error, setError] = useState<string | null>(null)
  const locales = Locale.literals.map((value) => ({ value, label: localeLabel[value]() }))

  const changeLocale = async (next: unknown) => {
    if (!isLocale(next) || next === locale) return
    setError(null)
    try {
      const saved = await updateClientSettings({ locale: next })
      await applyLocale(saved.locale)
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  return (
    <div className="flex flex-col gap-10">
      <MachineSetup />
      <SettingsGroup>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="settings-locale">{m.settings_language()}</FieldLabel>
            {error && <FieldError>{error}</FieldError>}
          </FieldContent>
          <Select items={locales} value={locale} onValueChange={changeLocale}>
            <SelectTrigger id="settings-locale" className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {locales.map((item) => (
                <SelectItem key={item.value} value={item.value} lang={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </SettingsGroup>
    </div>
  )
}
