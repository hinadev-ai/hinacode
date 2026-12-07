import { noUncappedErrorText } from "./noUncappedErrorText.ts"
import { ruleTester } from "./ruleTester.ts"

ruleTester.run("no-uncapped-error-text", noUncappedErrorText, {
  valid: [
    `<FieldError>{error}</FieldError>`,
    `<ErrorNotice cause={error} describe={(m) => m} />`,
    `<span className="text-destructive">-12</span>`,
    `<div className="group/field data-[invalid=true]:text-destructive">{children}</div>`,
    `<p className="min-w-0 flex-1 truncate text-xs text-destructive">{status}</p>`,
    `<p className="line-clamp-2 wrap-anywhere text-xs text-destructive">{error}</p>`,
    `<div role="alert" className="max-h-40 scrollbar-gutter-auto overflow-y-auto wrap-anywhere text-sm text-destructive">{error}</div>`,
    `<pre className="max-h-48 overflow-y-auto wrap-anywhere whitespace-pre-wrap text-destructive">{detail}</pre>`,
  ],
  invalid: [
    {
      code: `<pre className="max-h-48 overflow-y-auto wrap-anywhere text-destructive">{detail}</pre>`,
      errors: [{ messageId: "uncapped" }],
    },
    {
      code: `<p role="alert" className="text-sm text-destructive">{error}</p>`,
      errors: [{ messageId: "uncapped" }],
    },
    {
      code: `<p role="alert" className="text-xs wrap-anywhere text-destructive">{error}</p>`,
      errors: [{ messageId: "uncapped" }],
    },
    {
      code: `<div className="max-h-40 overflow-y-auto text-sm text-destructive">{error}</div>`,
      errors: [{ messageId: "uncapped" }],
    },
    {
      code: `<p className={ok ? "text-sm" : "text-sm text-destructive"}>{message}</p>`,
      errors: [{ messageId: "uncapped" }],
    },
  ],
})
