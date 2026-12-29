import { type Node, Parser } from "acorn"
import jsx from "acorn-jsx"
import { type Cut, scan } from "./scan.ts"

export type Compiled =
  | { readonly ok: true; readonly code: string; readonly literals: ReadonlySet<string>; readonly consumed: number }
  | { readonly ok: false; readonly message: string }

interface SyntaxNode extends Node {
  readonly [key: string]: unknown
}

const MAX_CUTS_TRIED = 80
const JsxParser = Parser.extend(jsx())

const isNode = (value: unknown): value is SyntaxNode =>
  typeof value === "object" && value !== null && "type" in value && "start" in value && "end" in value

const nodesIn = (value: unknown): ReadonlyArray<SyntaxNode> =>
  Array.isArray(value) ? value.filter(isNode) : isNode(value) ? [value] : []

const isElement = (node: SyntaxNode) => node.type === "JSXElement" || node.type === "JSXFragment"

const FUNCTIONS: ReadonlyArray<string> = ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]
const SILENT_CALLS: ReadonlyArray<unknown> = ["push", "unshift", "set", "add", "forEach"]

const holdsElement = (node: SyntaxNode): boolean =>
  isElement(node) || Object.values(node).some((value) => nodesIn(value).some(holdsElement))

const isSilent = (expression: SyntaxNode | undefined) => {
  if (expression?.type === "AssignmentExpression") return true
  const [callee] = nodesIn(expression?.["callee"])
  const [property] = nodesIn(callee?.["property"])
  return SILENT_CALLS.includes(property?.["name"])
}

const isShown = (node: SyntaxNode) =>
  node.type === "ReturnStatement" ||
  (node.type === "ExpressionStatement" && holdsElement(node) && !isSilent(nodesIn(node["expression"])[0]))

const piecesIn = (node: SyntaxNode, inProgram: boolean): ReadonlyArray<SyntaxNode> => {
  const showsHere = inProgram && !FUNCTIONS.includes(node.type)
  return isElement(node) || (showsHere && isShown(node))
    ? [node]
    : Object.values(node).flatMap((value) => nodesIn(value).flatMap((child) => piecesIn(child, showsHere)))
}

const textLiteralsIn = (node: SyntaxNode): ReadonlyArray<string> =>
  node.type === "Literal" && typeof node["value"] === "string"
    ? [node["value"]]
    : Object.values(node).flatMap((value) => nodesIn(value).flatMap(textLiteralsIn))

const childText = (value: string) => {
  const lines = value.split(/\r\n|\n|\r/)
  return lines
    .map((line, index) => {
      const start = index === 0 ? line : line.replace(/^[ \t]+/, "")
      return index === lines.length - 1 ? start : start.replace(/[ \t]+$/, "")
    })
    .filter((line) => line !== "")
    .join(" ")
}

const generate = (source: string, program: SyntaxNode) => {
  const expression = (node: SyntaxNode, inProgram = false): string => {
    let code = ""
    let from = node.start
    for (const piece of piecesIn(node, inProgram)) {
      code += source.slice(from, piece.start) + (isElement(piece) ? elementCode(piece) : shownCode(piece))
      from = piece.end
    }
    return code + source.slice(from, node.end)
  }

  const only = (value: unknown): SyntaxNode => {
    const [node] = nodesIn(value)
    if (node === undefined) throw new SyntaxError("The interface has an incomplete element.")
    return node
  }

  const nameCode = (name: SyntaxNode) => {
    if (name.type === "JSXNamespacedName") throw new SyntaxError("Element names cannot contain a colon.")
    const text = source.slice(name.start, name.end)
    return name.type === "JSXIdentifier" && /^[a-z]/.test(text) ? JSON.stringify(text) : text
  }

  const attributeCode = (attribute: SyntaxNode) => {
    if (attribute.type === "JSXSpreadAttribute") return `...(${expression(only(attribute["argument"]))})`
    const name = only(attribute["name"])
    const key = JSON.stringify(source.slice(name.start, name.end))
    const [value] = nodesIn(attribute["value"])
    if (value === undefined) return `${key}: true`
    if (value.type === "Literal") return `${key}: ${JSON.stringify(value["value"])}`
    return `${key}: (${expression(value.type === "JSXExpressionContainer" ? only(value["expression"]) : value)})`
  }

  const childCode = (child: SyntaxNode): ReadonlyArray<string> => {
    if (child.type === "JSXText") {
      const text = childText(String(child["value"]))
      return text === "" ? [] : [JSON.stringify(text)]
    }
    if (child.type === "JSXExpressionContainer") {
      const inner = only(child["expression"])
      return inner.type === "JSXEmptyExpression" ? [] : [`(${expression(inner)})`]
    }
    return [expression(child)]
  }

  const elementCode = (element: SyntaxNode): string => {
    const children = nodesIn(element["children"]).flatMap(childCode)
    if (element.type === "JSXFragment") return `[${children.join(", ")}]`
    const opening = only(element["openingElement"])
    const props = nodesIn(opening["attributes"]).map(attributeCode)
    return `__h(${[nameCode(only(opening["name"])), `{${props.join(", ")}}`, ...children].join(", ")})`
  }

  const shownCode = (statement: SyntaxNode) => {
    if (statement.type === "ExpressionStatement") return `__emit(${expression(only(statement["expression"]))});`
    const [argument] = nodesIn(statement["argument"])
    return argument === undefined ? "return;" : `{ __emit(${expression(argument)}); return; }`
  }

  return nodesIn(program["body"])
    .map((statement) => `${expression(statement, true)};`)
    .join("\n")
}

const compileCut = (source: string, breaks: ReadonlyArray<number>, { at, closers }: Cut) => {
  let text = ""
  let from = 0
  for (const position of breaks.filter((offset) => offset < at)) {
    text += `${source.slice(from, position)};`
    from = position
  }
  text += source.slice(from, at) + closers
  const program: unknown = JsxParser.parse(text, {
    ecmaVersion: 2024,
    sourceType: "script",
    allowReturnOutsideFunction: true,
  })
  if (!isNode(program)) throw new SyntaxError("The interface could not be read.")
  return { code: generate(text, program), literals: new Set(textLiteralsIn(program)) }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const compile = (source: string, { complete }: { readonly complete: boolean }): Compiled => {
  const { breaks, cuts } = scan(source)
  if (complete) {
    try {
      return {
        ok: true,
        ...compileCut(source, breaks, { at: source.length, closers: "" }),
        consumed: source.length,
      }
    } catch (error) {
      return { ok: false, message: messageOf(error) }
    }
  }
  let message = "Nothing to show yet."
  for (const cut of cuts.slice(-MAX_CUTS_TRIED).toReversed()) {
    try {
      return { ok: true, ...compileCut(source, breaks, cut), consumed: cut.at }
    } catch (error) {
      message = messageOf(error)
    }
  }
  return { ok: false, message }
}
