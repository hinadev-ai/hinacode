import { defineRule, type ESTree } from "@oxlint/plugins"
import { classNameVisitor, utilityOf } from "./classNames.ts"

const BLOCK_TEXT_ELEMENTS = new Set(["p", "div", "pre", "output"])
const CLAMPS_LINES = /^(truncate|line-clamp-.+)$/
const CAPS_HEIGHT = /^max-h-.+$/
const SCROLLS_VERTICAL = /^overflow(-y)?-auto$/
const WRAPS_PRE = /^whitespace-pre-(wrap|line)$/

const elementName = (node: ESTree.Node) =>
  node.type === "JSXOpeningElement" && node.name.type === "JSXIdentifier" ? node.name.name : undefined

export const noUncappedErrorText = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require destructive error text blocks to bound height and wrap or truncate long tokens." },
    messages: {
      uncapped:
        "Unbounded destructive text can push dialogs or panels off screen on long errors or unbroken tokens. Use <FieldError> or <ErrorNotice>, or bound this element with `truncate`, `line-clamp-*`, or `max-h-* overflow-y-auto wrap-anywhere`.",
    },
  },
  create(context) {
    return classNameVisitor((attribute, tokens) => {
      const tag = elementName(attribute.parent)
      if (!tag || !BLOCK_TEXT_ELEMENTS.has(tag)) return
      if (!tokens.includes("text-destructive")) return
      const utilities = tokens.map(utilityOf)
      const clamped = utilities.some((utility) => CLAMPS_LINES.test(utility))
      const cappedScroll =
        utilities.includes("wrap-anywhere") &&
        utilities.some((utility) => CAPS_HEIGHT.test(utility)) &&
        utilities.some((utility) => SCROLLS_VERTICAL.test(utility)) &&
        (tag !== "pre" || utilities.some((utility) => WRAPS_PRE.test(utility)))
      if (!clamped && !cappedScroll) context.report({ node: attribute, messageId: "uncapped" })
    })
  },
})
