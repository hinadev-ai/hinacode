import { defineRule, type ESTree } from "@oxlint/plugins"

const WORD = /\p{L}{2,}/u
const COPY_ATTRIBUTES = new Set(["aria-label", "title", "placeholder", "alt"])
const CODE_ELEMENTS = new Set(["code", "kbd", "pre", "samp"])
const SINGLE_CODE_TOKEN = /^\s*[^\s]*[/:.$_@=-][^\s]*\s*$/

const isCopy = (text: string) => WORD.test(text) && !SINGLE_CODE_TOKEN.test(text)

const insideCode = (node: ESTree.Node) => {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type !== "JSXElement") continue
    const name = parent.openingElement.name
    if (name.type === "JSXIdentifier" && CODE_ELEMENTS.has(name.name)) return true
  }
  return false
}

const stringOf = (value: ESTree.JSXAttribute["value"]) => {
  if (value?.type === "Literal" && typeof value.value === "string") return value.value
  if (value?.type === "JSXExpressionContainer" && value.expression.type === "Literal") {
    return typeof value.expression.value === "string" ? value.expression.value : null
  }
  return null
}

export const noHardcodedCopy = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow UI copy written inline instead of in the message catalogs." },
    messages: {
      hardcodedCopy:
        "`{{text}}` is UI copy. Add a key to every catalog in messages/ (en, zh-TW, zh-CN, ja) and render it with m.<key>().",
    },
  },
  create(context) {
    const report = (node: ESTree.Node, text: string) =>
      context.report({ node, messageId: "hardcodedCopy", data: { text: text.trim().slice(0, 40) } })
    return {
      JSXText(node) {
        if (isCopy(node.value) && !insideCode(node)) report(node, node.value)
      },
      JSXAttribute(attribute) {
        if (attribute.name.type !== "JSXIdentifier" || !COPY_ATTRIBUTES.has(attribute.name.name)) return
        const text = stringOf(attribute.value)
        if (text !== null && isCopy(text)) report(attribute, text)
      },
    }
  },
})
