import { WarningIcon } from "@hinacode/icons"
import { m } from "../../paraglide/messages.js"

export function PlaintextWarning() {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-lg border border-attention/30 bg-attention/10 px-3 py-2 text-sm"
    >
      <WarningIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-attention" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium text-attention">{m.settings_secret_storage_plaintext()}</p>
        <p className="text-muted-foreground">
          {m.settings_secret_storage_plaintext_hint_before()}{" "}
          <code className="font-mono text-[0.85em] text-foreground">hinacode serve</code>{" "}
          {m.settings_secret_storage_plaintext_hint_after()}
        </p>
      </div>
    </div>
  )
}
