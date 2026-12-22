import { defineRule, type ESTree } from "@oxlint/plugins"

const isClassNameProp = (node: ESTree.Node) =>
  (node.type === "Identifier" && node.name === "className") ||
  (node.type === "MemberExpression" && node.property.type === "Identifier" && node.property.name === "className")

const concatenatesClassName = (node: ESTree.Node | null | undefined): boolean => {
  if (!node) return false
  if (node.type === "TemplateLiteral") return node.expressions.some(isClassNameProp)
  if (node.type === "BinaryExpression" && node.operator === "+") {
    return isClassNameProp(node.left) || isClassNameProp(node.right) || concatenatesClassName(node.left)
  }
  return false
}

export const mergeClassNameProp = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require cn() when a component adds a className prop to its own classes." },
    messages: {
      concatenated:
        "Merge the `className` prop with cn(). Concatenated, a caller's `h-6` sits next to your `h-7` and the stylesheet order picks one.",
    },
  },
  create(context) {
    return {
      JSXAttribute(attribute) {
        if (attribute.name.type !== "JSXIdentifier" || attribute.name.name !== "className") return
        const value = attribute.value
        if (value?.type === "JSXExpressionContainer" && value.expression.type !== "JSXEmptyExpression") {
          if (concatenatesClassName(value.expression)) context.report({ node: attribute, messageId: "concatenated" })
        }
      },
    }
  },
})
