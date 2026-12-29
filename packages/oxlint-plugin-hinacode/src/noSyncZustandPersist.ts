import { defineRule, type ESTree } from "@oxlint/plugins"

const GLOBAL_OBJECTS = new Set(["window", "globalThis", "self"])

const isRawLocalStorage = (node: ESTree.Node | null | undefined): boolean => {
  if (!node) return false
  if (node.type === "Identifier" && node.name === "localStorage") return true
  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.object.type === "Identifier" &&
    GLOBAL_OBJECTS.has(node.object.name) &&
    node.property.type === "Identifier" &&
    node.property.name === "localStorage"
  ) {
    return true
  }
  if (node.type === "ConditionalExpression") {
    return isRawLocalStorage(node.consequent) || isRawLocalStorage(node.alternate)
  }
  if (node.type === "LogicalExpression") {
    return isRawLocalStorage(node.left) || isRawLocalStorage(node.right)
  }
  return false
}

const returnsRawLocalStorage = (fn: ESTree.Node): boolean => {
  if (fn.type === "ArrowFunctionExpression" && fn.body.type !== "BlockStatement") {
    return isRawLocalStorage(fn.body)
  }
  if (
    (fn.type === "ArrowFunctionExpression" || fn.type === "FunctionExpression") &&
    fn.body !== null &&
    fn.body.type === "BlockStatement"
  ) {
    return fn.body.body.some((stmt) => stmt.type === "ReturnStatement" && isRawLocalStorage(stmt.argument))
  }
  return false
}

export const noSyncZustandPersist = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow passing raw localStorage directly to Zustand createJSONStorage without a debounced or deferred storage adapter.",
    },
    messages: {
      syncPersist:
        "Do not pass raw `localStorage` directly to `createJSONStorage`. Wrap it in a debounced or deferred storage adapter so rapid store updates do not block the main thread.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type !== "Identifier" || node.callee.name !== "createJSONStorage") return
        const factory = node.arguments[0]
        if (!factory || factory.type === "SpreadElement") return
        if (returnsRawLocalStorage(factory)) {
          context.report({ node, messageId: "syncPersist" })
        }
      },
    }
  },
})
