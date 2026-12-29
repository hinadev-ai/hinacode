import type { Context, ESTree, Variable } from "@oxlint/plugins"

export type Identifier = Extract<ESTree.Node, { type: "Identifier" }>

export const STATE_HOOKS = new Set(["useState", "useReducer", "useActionState", "useOptimistic"])

type Reference = { api: string; node: Identifier | ESTree.MemberExpression }

export function reactReferences(context: Context, declaration: ESTree.ImportDeclaration): Reference[] {
  if (declaration.source.value !== "react") return []
  return declaration.specifiers.flatMap((specifier) =>
    context.sourceCode.getDeclaredVariables(specifier).flatMap((variable) =>
      variable.references.flatMap(({ identifier }): Reference[] => {
        if (specifier.type === "ImportSpecifier") return [{ api: exportName(specifier.imported), node: identifier }]
        const member = identifier.parent
        if (member.type !== "MemberExpression" || member.computed || member.object !== identifier) return []
        return [{ api: exportName(member.property), node: member }]
      }),
    ),
  )
}

export function isCallee(node: ESTree.Node): boolean {
  return node.parent?.type === "CallExpression" && node.parent.callee === node
}

function exportName(node: ESTree.Node): string {
  if (node.type === "Identifier") return node.name
  if (node.type === "Literal") return String(node.value)
  return ""
}

export function secondBinding(sourceCode: Context["sourceCode"], call: ESTree.Node): Variable | undefined {
  const declarator = call.parent
  if (declarator?.type !== "VariableDeclarator" || declarator.id.type !== "ArrayPattern") return undefined
  const element = declarator.id.elements[1]
  if (element?.type !== "Identifier") return undefined
  return sourceCode.getDeclaredVariables(declarator).find((variable) => variable.name === element.name)
}

export function isFunction(node: ESTree.Node): node is ESTree.Function | ESTree.ArrowFunctionExpression {
  return (
    node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression" || node.type === "FunctionDeclaration"
  )
}

export function functionName(fn: ESTree.Function | ESTree.ArrowFunctionExpression): string | undefined {
  if ((fn.type === "FunctionDeclaration" || fn.type === "FunctionExpression") && fn.id) return fn.id.name
  const parent = fn.parent
  if (parent?.type === "VariableDeclarator" && parent.id.type === "Identifier") return parent.id.name
  return undefined
}

export function isComponentOrHookName(name: string | undefined): boolean {
  return name !== undefined && /^(?:[A-Z]|use[A-Z])/.test(name)
}

const SYNC_HIGHER_ORDER_METHODS = new Set([
  "map",
  "flatMap",
  "filter",
  "reduce",
  "reduceRight",
  "forEach",
  "some",
  "every",
  "find",
  "findIndex",
  "sort",
  "toSorted",
])

export function isSyncCallback(fn: ESTree.Function | ESTree.ArrowFunctionExpression): boolean {
  const parent = fn.parent
  if (!parent || parent.type !== "CallExpression") return false
  if (parent.callee === fn) return true
  if (parent.arguments[0] !== fn) return false
  if (parent.callee.type === "Identifier" && parent.callee.name === "useMemo") return true
  if (
    parent.callee.type === "MemberExpression" &&
    !parent.callee.computed &&
    parent.callee.property.type === "Identifier" &&
    (SYNC_HIGHER_ORDER_METHODS.has(parent.callee.property.name) || parent.callee.property.name === "useMemo")
  ) {
    return true
  }
  return false
}

export function enclosingSyncFunction(node: ESTree.Node): ESTree.Function | ESTree.ArrowFunctionExpression | undefined {
  for (let current = node.parent; current; current = current.parent) {
    if (!isFunction(current)) continue
    if (isSyncCallback(current)) continue
    return current
  }
  return undefined
}

export function enclosingRenderFunction(
  node: ESTree.Node,
): ESTree.Function | ESTree.ArrowFunctionExpression | undefined {
  const fn = enclosingSyncFunction(node)
  return fn && isComponentOrHookName(functionName(fn)) ? fn : undefined
}
