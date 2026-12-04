import { defineRule } from "@oxlint/plugins"
import { classNameVisitor, splitTopLevel } from "./classNames.ts"

const VIEWPORT_VARIANT = /^(not-)?(((max|min)-)?(sm|md|lg|xl|2xl)|(max|min)-\[.*\]|\[@media.*(width|height).*\])$/

const viewportVariantOf = (token: string) =>
  splitTopLevel(token)
    .slice(0, -1)
    .find((variant) => VIEWPORT_VARIANT.test(variant))

export const noViewportBreakpoint = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow viewport breakpoints in components that sit in resizable panels." },
    messages: {
      viewportBreakpoint:
        "`{{utility}}` follows the window, but panels resize on their own. Mark the parent `@container` and use `@sm:`, `@md:` or `@max-md:`. Disable this line only when the element really follows the window.",
    },
  },
  create(context) {
    return classNameVisitor((attribute, tokens) => {
      for (const utility of tokens.filter(viewportVariantOf))
        context.report({ node: attribute, messageId: "viewportBreakpoint", data: { utility } })
    })
  },
})
