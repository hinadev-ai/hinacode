import { defineRule, type Context, type ESTree } from "@oxlint/plugins"
import { enclosingRenderFunction, type Identifier, isCallee, isFunction, reactReferences } from "./react.ts"

const LAYOUT_PROPERTIES = new Set([
  "offsetWidth",
  "offsetHeight",
  "clientWidth",
  "clientHeight",
  "scrollWidth",
  "scrollHeight",
])

const GLOBAL_OBJECTS = new Set(["window", "globalThis", "self"])

const isLayoutCall = (node: ESTree.CallExpression): string | null => {
  const { callee } = node
  if (callee.type === "Identifier" && callee.name === "getComputedStyle") return "getComputedStyle"
  if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
    if (
      callee.property.name === "getComputedStyle" &&
      callee.object.type === "Identifier" &&
      GLOBAL_OBJECTS.has(callee.object.name)
    ) {
      return "getComputedStyle"
    }
    if (callee.property.name === "getBoundingClientRect") return "getBoundingClientRect"
  }
  return null
}

const isLayoutPropertyRead = (node: ESTree.MemberExpression): string | null => {
  if (node.computed || node.property.type !== "Identifier") return null
  if (!LAYOUT_PROPERTIES.has(node.property.name)) return null
  const parent = node.parent
  if (parent?.type === "AssignmentExpression" && parent.left === node) return null
  if (parent?.type === "UpdateExpression" && parent.argument === node) return null
  return node.property.name
}

const resolveFunctionFromArg = (
  sourceCode: Context["sourceCode"],
  arg: ESTree.Node,
  visited = new Set<ESTree.Node>(),
): ESTree.Function | ESTree.ArrowFunctionExpression | null => {
  if (visited.has(arg)) return null
  visited.add(arg)
  if (isFunction(arg)) return arg
  if (arg.type !== "Identifier") return null
  const scope = sourceCode.getScope(arg)
  for (let current: typeof scope | null = scope; current; current = current.upper) {
    const variable = current.set.get(arg.name)
    if (!variable) continue
    for (const def of variable.defs) {
      if (def.node.type === "FunctionDeclaration") return def.node
      if (def.node.type === "VariableDeclarator" && def.node.init) {
        return resolveFunctionFromArg(sourceCode, def.node.init, visited)
      }
    }
    break
  }
  return null
}

export const noLayoutReadInSnapshot = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow layout reads inside useSyncExternalStore snapshots or synchronously in React component render bodies.",
    },
    messages: {
      snapshot:
        "`{{api}}` forces a synchronous layout read inside a `useSyncExternalStore` snapshot. Cache the measurement from ResizeObserver or an effect instead.",
      render:
        "`{{api}}` forces a synchronous layout read during render. Measure in ResizeObserver, useLayoutEffect, or an event handler instead.",
    },
  },
  create(context) {
    const snapshotFunctions = new Set<ESTree.Node>()
    const localCalls: Array<{ readonly caller: ESTree.Node; readonly callee: Identifier }> = []
    const layoutReads: Array<{ readonly node: ESTree.Node; readonly api: string }> = []

    const enclosingAnyFunction = (node: ESTree.Node): ESTree.Node | null => {
      for (let current: ESTree.Node | null | undefined = node.parent; current; current = current.parent) {
        if (isFunction(current)) return current
      }
      return null
    }

    const expandSnapshotHelpers = () => {
      let changed = true
      while (changed) {
        changed = false
        for (const { caller, callee } of localCalls) {
          if (!snapshotFunctions.has(caller) && !isInsideSnapshot(caller)) continue
          const target = resolveFunctionFromArg(context.sourceCode, callee)
          if (target && !snapshotFunctions.has(target)) {
            snapshotFunctions.add(target)
            changed = true
          }
        }
      }
    }

    const isInsideSnapshot = (node: ESTree.Node): boolean => {
      for (let current: ESTree.Node | null | undefined = node.parent; current; current = current.parent) {
        if (snapshotFunctions.has(current)) return true
      }
      return false
    }

    return {
      ImportDeclaration(declaration) {
        for (const { api, node } of reactReferences(context, declaration)) {
          if (api !== "useSyncExternalStore" || !isCallee(node)) continue
          const call = node.parent as ESTree.CallExpression
          for (const arg of [call.arguments[1], call.arguments[2]]) {
            if (!arg || arg.type === "SpreadElement") continue
            const fn = resolveFunctionFromArg(context.sourceCode, arg)
            if (fn) snapshotFunctions.add(fn)
          }
        }
      },
      CallExpression(node) {
        const api = isLayoutCall(node)
        if (api) layoutReads.push({ node, api })
        if (node.callee.type === "Identifier") {
          const caller = enclosingAnyFunction(node)
          if (caller) localCalls.push({ caller, callee: node.callee })
        }
      },
      MemberExpression(node) {
        const api = isLayoutPropertyRead(node)
        if (api) layoutReads.push({ node, api })
      },
      "Program:exit"() {
        expandSnapshotHelpers()
        for (const { node, api } of layoutReads) {
          if (isInsideSnapshot(node)) {
            context.report({ node, messageId: "snapshot", data: { api } })
          } else if (enclosingRenderFunction(node)) {
            context.report({ node, messageId: "render", data: { api } })
          }
        }
      },
    }
  },
})
