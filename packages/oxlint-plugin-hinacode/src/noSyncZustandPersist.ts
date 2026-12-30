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

const hasStorageProperty = (options: ESTree.ObjectExpression): boolean =>
  options.properties.some(
    (prop) =>
      prop.type === "SpreadElement" ||
      (prop.type === "Property" &&
        !prop.computed &&
        ((prop.key.type === "Identifier" && prop.key.name === "storage") ||
          (prop.key.type === "Literal" && prop.key.value === "storage"))),
  )

export const noSyncZustandPersist = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow synchronous localStorage in Zustand persist middleware without a debounced or deferred storage adapter.",
    },
    messages: {
      syncPersist:
        "Do not persist Zustand stores directly to synchronous `localStorage`. Pass a debounced or deferred storage adapter so rapid store updates do not block the main thread.",
    },
  },
  create(context) {
    const persistNames = new Set<string>()
    return {
      ImportDeclaration(declaration) {
        if (declaration.source.value !== "zustand/middleware") return
        for (const specifier of declaration.specifiers) {
          if (
            specifier.type === "ImportSpecifier" &&
            specifier.imported.type === "Identifier" &&
            specifier.imported.name === "persist"
          ) {
            persistNames.add(specifier.local.name)
          }
        }
      },
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "createJSONStorage") {
          const factory = node.arguments[0]
          if (factory && factory.type !== "SpreadElement" && returnsRawLocalStorage(factory)) {
            context.report({ node, messageId: "syncPersist" })
          }
          return
        }
        if (node.callee.type === "Identifier" && persistNames.has(node.callee.name)) {
          const options = node.arguments[1]
          if (options?.type === "ObjectExpression" && !hasStorageProperty(options)) {
            context.report({ node: options, messageId: "syncPersist" })
          }
        }
      },
    }
  },
})
