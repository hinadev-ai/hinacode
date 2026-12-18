import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { type FormEvent, useState, useTransition } from "react"
import { CheckCircleFillIcon } from "@hinacode/icons"
import { SAKANA_KEY_SECRET } from "../../../shared/providers.ts"
import { useSettingsEnvironment } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise, modelsAtom, refreshAccountAtom, RpcError, secretStoredAtom } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { Field, FieldDescription, FieldError, FieldLabel } from "../ui/field.tsx"
import { Input } from "../ui/input.tsx"

type TestResult = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly text: string }

const orNull = (value: string) => (value.trim() === "" ? null : value.trim())

export function SakanaConnectionField() {
  const environment = useSettingsEnvironment()
  const refreshAccount = useAtomSet(refreshAccountAtom, { mode: "promise" })
  const refreshModels = useAtomRefresh(modelsAtom(environment, "sakana"))
  const keyStored = useAtomValue(secretStoredAtom(environment, SAKANA_KEY_SECRET))
  const refreshKeyStored = useAtomRefresh(secretStoredAtom(environment, SAKANA_KEY_SECRET))
  const [key, setKey] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<TestResult | null>(null)
  const [saving, startSaving] = useTransition()
  const hasKey = AsyncResult.getOrElse(keyStored, () => false)

  const reconnect = async () => {
    refreshKeyStored()
    refreshModels()
    await refreshAccount({ environment, provider: "sakana", accountId: null })
  }

  const test = async () => {
    setResult(null)
    try {
      const { models, source } = await callPromise("sakana.test", { key: orNull(key) }, { environment })
      setResult({
        ok: true,
        text: source === "cli" ? m.settings_sakana_connected_cli({ models }) : m.settings_sakana_connected({ models }),
      })
    } catch (cause) {
      setResult({ ok: false, text: cause instanceof RpcError ? cause.message : errorMessage(cause) })
    }
  }

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const next = orNull(key)
    if (next === null) return
    startSaving(async () => {
      setError(null)
      setResult(null)
      try {
        await callPromise("secrets.set", { name: SAKANA_KEY_SECRET, value: next }, { environment })
        setKey("")
        await reconnect()
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })
  }

  const clearKey = async () => {
    setError(null)
    setResult(null)
    try {
      await callPromise("secrets.clear", { name: SAKANA_KEY_SECRET }, { environment })
      await reconnect()
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <Field>
        <FieldLabel htmlFor="sakana-key">{m.settings_sakana_key_label()}</FieldLabel>
        <p aria-live="polite" className="flex items-center gap-1.5 text-sm">
          {hasKey ? (
            <>
              <CheckCircleFillIcon aria-hidden className="size-4 text-success" />
              {m.settings_linear_stored()}
            </>
          ) : (
            <span className="text-muted-foreground">{m.settings_linear_missing()}</span>
          )}
        </p>
        <div className="flex items-center gap-2">
          <Input
            id="sakana-key"
            type="password"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            placeholder={hasKey ? m.settings_sakana_key_replace_placeholder() : "fish_…"}
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 font-mono"
          />
          {hasKey && (
            <Button type="button" variant="ghost" action={clearKey}>
              {m.settings_linear_clear()}
            </Button>
          )}
        </div>
        <FieldDescription>{m.settings_sakana_key_hint()}</FieldDescription>
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="outline" disabled={saving || orNull(key) === null}>
          {m.settings_save()}
        </Button>
        <Button type="button" variant="ghost" action={test}>
          {m.settings_magpie_test()}
        </Button>
        {result && (
          <p
            aria-live="polite"
            className={result.ok ? "flex items-center gap-1.5 text-sm" : "text-sm text-destructive"}
          >
            {result.ok && <CheckCircleFillIcon aria-hidden className="size-4 text-success" />}
            {result.text}
          </p>
        )}
      </div>
      {error && <FieldError>{error}</FieldError>}
    </form>
  )
}
