import { defineRule } from "@oxlint/plugins"
import { enclosingRenderFunction } from "./react.ts"

export const noJsonStringifyInRender = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow JSON.stringify calls synchronously in React component or hook render bodies." },
    messages: {
      jsonStringify:
        "`JSON.stringify` runs synchronously during render. Precompute or format outside the render path, or move into an event handler or effect.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (
          node.callee.type !== "MemberExpression" ||
          node.callee.computed ||
          node.callee.object.type !== "Identifier" ||
          node.callee.object.name !== "JSON" ||
          node.callee.property.type !== "Identifier" ||
          node.callee.property.name !== "stringify"
        ) {
          return
        }
        if (enclosingRenderFunction(node)) {
          context.report({ node, messageId: "jsonStringify" })
        }
      },
    }
  },
})
