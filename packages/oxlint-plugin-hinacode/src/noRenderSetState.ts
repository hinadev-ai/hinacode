import { defineRule, type ESTree, type Variable } from "@oxlint/plugins"
import { enclosingSyncFunction, isCallee, reactReferences, secondBinding, STATE_HOOKS } from "./react.ts"

export const noRenderSetState = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow calling a state setter synchronously during render, even behind a guard." },
    messages: {
      renderSetState:
        "`{{setter}}` runs synchronously during render and forces an extra render pass. Derive the value during render or update state in an event handler or external store.",
    },
  },
  create(context) {
    const setters: Array<{ readonly variable: Variable; readonly owner: ESTree.Node }> = []
    return {
      ImportDeclaration(declaration) {
        for (const { api, node } of reactReferences(context, declaration)) {
          if (!isCallee(node) || !STATE_HOOKS.has(api)) continue
          const call = node.parent as ESTree.CallExpression
          const variable = secondBinding(context.sourceCode, call)
          const owner = enclosingSyncFunction(call)
          if (variable && owner) setters.push({ variable, owner })
        }
      },
      "Program:exit"() {
        for (const { variable, owner } of setters) {
          for (const { identifier, init } of variable.references) {
            if (init || !isCallee(identifier)) continue
            if (enclosingSyncFunction(identifier) === owner) {
              context.report({ node: identifier, messageId: "renderSetState", data: { setter: variable.name } })
            }
          }
        }
      },
    }
  },
})
